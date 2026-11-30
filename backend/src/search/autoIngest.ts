/**
 * autoIngest.ts
 * -------------
 * Ingestão automática e transparente: ao receber uma consulta de busca,
 * detecta tags do Stack Overflow relacionadas e, se ainda não coletadas,
 * dispara a coleta em background (fire-and-forget) sem bloquear a resposta.
 *
 * Fluxo:
 *   busca chega → detecta tags → marca como "em progresso" →
 *   resposta enviada imediatamente → fetch SO em background →
 *   rebuild do índice → marca como concluído
 *
 * Estados por tag:
 *   pending   → nunca foi buscada
 *   fetching  → está buscando agora
 *   done      → já foi coletada (não busca de novo)
 *   error     → falhou; volta a tentar na próxima busca que mencionar essa tag
 */

import { db } from '../db/schema.js'
import { fetchStackOverflowQuestionsPaged } from '../stackoverflow/stackoverflowClient.js'
import { ingestQuestions } from '../corpus/corpusManager.js'
import { buildInvertedIndex } from '../index/invertedIndex.js'

// ── Configurações ─────────────────────────────────────────────────────────────

/** Quantas perguntas coletar por tag durante o auto-ingest (2 páginas de 100) */
const LIMIT_PER_TAG = 200

/** Intervalo entre páginas ao buscar (ms) — respeita rate-limit da API */
const PAGE_DELAY_MS = 800

/** Apenas 1 tag por vez em background para não sobrecarregar a API */
let isAnyFetchRunning = false
let stopRequested = false

export function stopAutoIngest(): void {
  stopRequested = true
  fetchQueue.length = 0
}

// ── Mapeamento query → tags SO ────────────────────────────────────────────────

/**
 * Dicionário de termos de query → tags canônicas do Stack Overflow.
 * Se um termo da query (stemmed ou não) bater aqui, a tag correspondente
 * é adicionada à lista de coleta automática.
 */
const TERM_TO_SO_TAG: Record<string, string> = {
  // Python
  python: 'python', py: 'python', pandas: 'python', numpy: 'python',
  flask: 'python', django: 'python', asyncio: 'python', pip: 'python',
  virtualenv: 'python', pydantic: 'python',

  // JavaScript
  javascript: 'javascript', js: 'javascript', promise: 'javascript',
  closure: 'javascript', prototype: 'javascript', 'event-loop': 'javascript',
  callback: 'javascript', fetch: 'javascript', dom: 'javascript',

  // TypeScript
  typescript: 'typescript', ts: 'typescript', interface: 'typescript',
  generics: 'typescript', decorator: 'typescript', enum: 'typescript',

  // React
  react: 'reactjs', reactjs: 'reactjs', redux: 'reactjs', hook: 'reactjs',
  useeffect: 'reactjs', usestate: 'reactjs', component: 'reactjs',
  jsx: 'reactjs', tsx: 'reactjs', memo: 'reactjs',

  // SQL / Database
  sql: 'sql', mysql: 'sql', postgres: 'sql', postgresql: 'sql',
  sqlite: 'sql', join: 'sql', query: 'sql', database: 'sql',
  index: 'sql', transaction: 'sql', aggregate: 'sql',

  // Git
  git: 'git', commit: 'git', merge: 'git', rebase: 'git', branch: 'git',
  stash: 'git', reset: 'git', cherry: 'git', conflict: 'git',

  // Docker
  docker: 'docker', dockerfile: 'docker', container: 'docker',
  compose: 'docker', image: 'docker', kubernetes: 'docker', k8s: 'docker',

  // Algorithms
  algorithm: 'algorithms', sort: 'algorithms', search: 'algorithms',
  graph: 'algorithms', tree: 'algorithms', heap: 'algorithms',
  dp: 'algorithms', recursion: 'algorithms', complexity: 'algorithms',
  bfs: 'algorithms', dfs: 'algorithms', binary: 'algorithms',

  // Node.js
  node: 'node.js', nodejs: 'node.js', npm: 'node.js', express: 'node.js',
  middleware: 'node.js', stream: 'node.js', buffer: 'node.js',

  // Java
  java: 'java', spring: 'java', maven: 'java', gradle: 'java',
  jvm: 'java', lambda: 'java', stream_java: 'java',

  // C / C++
  c: 'c', cpp: 'c++', 'c++': 'c++', pointer: 'c', memory: 'c++',
  malloc: 'c', struct: 'c',

  // Rust
  rust: 'rust', ownership: 'rust', borrow: 'rust', lifetime: 'rust',
  cargo: 'rust',

  // Go
  go: 'go', golang: 'go', goroutine: 'go', channel: 'go',

  // Outros comuns
  regex: 'regex', css: 'css', html: 'html', api: 'rest',
  rest: 'rest', graphql: 'graphql', linux: 'linux', bash: 'bash',
  shell: 'bash', network: 'networking', http: 'http', json: 'json',
}

/**
 * Detecta tags do Stack Overflow a partir dos termos de uma query bruta.
 * Retorna lista de tags únicas deduzidas da query.
 */
export function detectTagsFromQuery(rawQuery: string): string[] {
  const tokens = rawQuery
    .toLowerCase()
    .split(/[\s\-_.]+/)
    .filter((t) => t.length > 1)

  const tags = new Set<string>()
  for (const token of tokens) {
    const mapped = TERM_TO_SO_TAG[token]
    if (mapped) tags.add(mapped)
  }
  return Array.from(tags)
}

// ── Rastreamento de estado por tag ────────────────────────────────────────────

type TagStatus = 'pending' | 'fetching' | 'done' | 'error'

interface TagState {
  status: TagStatus
  startedAt?: number
  finishedAt?: number
  docsAdded?: number
  error?: string
}

/** Estado em memória — persiste enquanto o server estiver rodando */
const tagStates = new Map<string, TagState>()

/** Inicializa o estado a partir de tags já registradas na tabela `auto_ingest_log` do DB */
function initFromDb() {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS auto_ingest_log (
        tag        TEXT PRIMARY KEY,
        status     TEXT NOT NULL DEFAULT 'done',
        docs_added INTEGER NOT NULL DEFAULT 0,
        finished_at TEXT
      )
    `)
    const rows = db.prepare('SELECT tag, status, docs_added FROM auto_ingest_log').all() as {
      tag: string; status: string; docs_added: number
    }[]
    for (const row of rows) {
      tagStates.set(row.tag, {
        status: row.status as TagStatus,
        docsAdded: row.docs_added,
      })
    }
  } catch {
    // DB pode não estar acessível na inicialização — ignora e usa apenas memória
  }
}

initFromDb()

function persistTagDone(tag: string, docsAdded: number) {
  try {
    db.prepare(`
      INSERT INTO auto_ingest_log (tag, status, docs_added, finished_at)
      VALUES (?, 'done', ?, datetime('now'))
      ON CONFLICT(tag) DO UPDATE SET
        status = 'done', docs_added = excluded.docs_added, finished_at = excluded.finished_at
    `).run(tag, docsAdded)
  } catch { /* ignora falhas de log */ }
}

/** Retorna o status de uma tag, ou 'pending' se nunca vista */
export function getTagStatus(tag: string): TagState {
  return tagStates.get(tag) ?? { status: 'pending' }
}

/** Retorna o estado de todas as tags conhecidas */
export function getAllTagStates(): Record<string, TagState> {
  const result: Record<string, TagState> = {}
  for (const [tag, state] of tagStates.entries()) {
    result[tag] = state
  }
  return result
}

// ── Motor de auto-ingest ──────────────────────────────────────────────────────

/**
 * Fila de tags a coletar. Tags são adicionadas via `scheduleAutoIngest`
 * e processadas sequencialmente por `drainQueue`.
 */
const fetchQueue: string[] = []

async function drainQueue() {
  if (isAnyFetchRunning || fetchQueue.length === 0) return
  isAnyFetchRunning = true
  stopRequested = false
  let needsIndexRebuild = false

  while (fetchQueue.length > 0 && !stopRequested) {
    const tag = fetchQueue.shift()!

    // Verifica novamente — pode ter sido enfileirado mais de uma vez
    const state = tagStates.get(tag)
    if (state?.status === 'done' || state?.status === 'fetching') continue

    tagStates.set(tag, { status: 'fetching', startedAt: Date.now() })
    console.log(`[autoIngest] ▶ Iniciando coleta background: [${tag}] (até ${LIMIT_PER_TAG} perguntas)`)

    try {
      const questions = await fetchStackOverflowQuestionsPaged(tag, LIMIT_PER_TAG, 'votes', PAGE_DELAY_MS)
      if (stopRequested) break
      const count = ingestQuestions(questions)
      if (count > 0) needsIndexRebuild = true

      tagStates.set(tag, { status: 'done', docsAdded: count, finishedAt: Date.now() })
      persistTagDone(tag, count)
      console.log(`[autoIngest] ✓ [${tag}] concluído — ${count} perguntas adicionadas.`)
    } catch (err) {
      const message = (err as Error).message
      tagStates.set(tag, { status: 'error', error: message })
      console.warn(`[autoIngest] ✗ [${tag}] falhou: ${message}`)
    }

    // Pausa entre tags para não estressar a API
    if (fetchQueue.length > 0 && !stopRequested) {
      await new Promise((r) => setTimeout(r, 1000))
    }
  }

  // Reconstrói o índice uma única vez ao final da fila em vez de após cada tag
  if (needsIndexRebuild && !stopRequested) {
    console.log('[autoIngest] ⟳ Reconstruindo índice invertido...')
    buildInvertedIndex()
    console.log('[autoIngest] ✓ Índice invertido atualizado.')
  }

  isAnyFetchRunning = false
}

/**
 * Ponto de entrada principal: chamado pelo endpoint de busca com as tags detectadas.
 * Tags já coletadas ou em progresso são ignoradas silenciosamente.
 * As novas são adicionadas à fila e o processamento começa em background.
 */
export function scheduleAutoIngest(tags: string[]): string[] {
  const queued: string[] = []

  for (const tag of tags) {
    const state = tagStates.get(tag)
    if (!state || state.status === 'error') {
      // Nunca tentou ou falhou antes — enfileira
      if (!fetchQueue.includes(tag)) {
        fetchQueue.push(tag)
        queued.push(tag)
      }
    }
    // 'pending', 'fetching', 'done' → ignora
  }

  if (queued.length > 0) {
    // Fire-and-forget: não aguarda, não bloqueia a resposta de busca
    drainQueue().catch((err) =>
      console.error('[autoIngest] Erro inesperado no drainQueue:', err),
    )
  }

  return queued
}
