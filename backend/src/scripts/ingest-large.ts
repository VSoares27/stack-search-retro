/**
 * ingest-large.ts
 * ---------------
 * Script de ingestão em larga escala: coleta até 10.000 perguntas do Stack Overflow
 * usando paginação automática (100 itens/página) distribuídas em 10 tags técnicas.
 *
 * Uso:
 *   npm run ingest:large
 *   npm run ingest:large -- --limit=500          # 500 por tag
 *   npm run ingest:large -- --tags=rust,go,swift # tags customizadas
 *
 * Requisitos:
 *   - STACKEXCHANGE_KEY definida no .env (cota de 10.000 req/dia com key)
 *   - Sem key: cota de ~300 req/dia (suficiente para ~300 documentos totais)
 */

import '../db/schema.js'
import { fetchStackOverflowQuestionsPaged } from '../stackoverflow/stackoverflowClient.js'
import { ingestQuestions, corpusSize } from '../corpus/corpusManager.js'
import { buildInvertedIndex, vocabularySize } from '../index/invertedIndex.js'

// 10 tags × 1000 perguntas = até 10.000 documentos
// Ajuste se quiser menos tags ou menos por tag.
const DEFAULT_LIMIT_PER_TAG = 1000

const DEFAULT_TAGS = [
  'python',       // ~1000
  'javascript',   // ~1000
  'typescript',   // ~1000
  'reactjs',      // ~1000
  'sql',          // ~1000
  'git',          // ~1000
  'docker',       // ~1000
  'algorithms',   // ~1000
  'node.js',      // ~1000
  'java',         // ~1000
]

function parseArgs(): { tags: string[]; limit: number } {
  const args = process.argv.slice(2)
  let limit = DEFAULT_LIMIT_PER_TAG
  const rawTags: string[] = []

  for (const arg of args) {
    if (arg.startsWith('--limit=')) {
      const parsed = parseInt(arg.replace('--limit=', ''), 10)
      if (!isNaN(parsed) && parsed > 0) limit = parsed
    } else if (arg.startsWith('--tags=')) {
      rawTags.push(...arg.replace('--tags=', '').split(','))
    } else if (!arg.startsWith('--')) {
      rawTags.push(arg)
    }
  }

  const cleanTags = rawTags.map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0)
  return { tags: cleanTags.length > 0 ? cleanTags : DEFAULT_TAGS, limit }
}

async function main() {
  const { tags, limit } = parseArgs()
  const targetTotal = tags.length * limit

  console.log('╔══════════════════════════════════════════════════════╗')
  console.log('║         INGESTÃO EM LARGA ESCALA — RETRØVA           ║')
  console.log('╚══════════════════════════════════════════════════════╝')
  console.log(`Tags       : [${tags.join(', ')}]`)
  console.log(`Por tag    : até ${limit} perguntas`)
  console.log(`Meta total : até ${targetTotal} perguntas\n`)

  let totalIngested = 0
  const tagResults: { tag: string; count: number; status: string }[] = []

  for (let i = 0; i < tags.length; i++) {
    const tag = tags[i]
    const prefix = `[${i + 1}/${tags.length}] [${tag}]`
    process.stdout.write(`${prefix} Coletando ${limit} perguntas via paginação...\n`)

    try {
      const questions = await fetchStackOverflowQuestionsPaged(tag, limit, 'votes', 1200)
      const count = ingestQuestions(questions)
      totalIngested += count
      tagResults.push({ tag, count, status: '✓' })
      console.log(`${prefix} → ${count} perguntas ingeridas no corpus.`)
    } catch (err) {
      const msg = (err as Error).message
      tagResults.push({ tag, count: 0, status: `✗ ${msg}` })
      console.warn(`${prefix} → FALHA: ${msg}`)
    }

    // Pausa entre tags (além da pausa já feita entre páginas)
    if (i < tags.length - 1) {
      process.stdout.write(`  Aguardando 2 s antes da próxima tag...\n`)
      await new Promise((r) => setTimeout(r, 2000))
    }
  }

  console.log('\n══════════════════════════════════════════════════════')
  console.log('Reconstruindo vocabulário e índice invertido...')
  const indexResult = buildInvertedIndex()

  console.log('\n╔══════════════════════════════════════════════════════╗')
  console.log('║                RESUMO DA INGESTÃO                    ║')
  console.log('╚══════════════════════════════════════════════════════╝')
  for (const r of tagResults) {
    console.log(`  ${r.status.startsWith('✓') ? '✓' : '✗'} [${r.tag.padEnd(12)}] ${String(r.count).padStart(5)} perguntas  ${r.status.startsWith('✓') ? '' : '— ' + r.status.slice(2)}`)
  }
  console.log('──────────────────────────────────────────────────────')
  console.log(`  Total ingerido esta execução : ${totalIngested}`)
  console.log(`  Total no corpus (acumulado)  : ${corpusSize()}`)
  console.log(`  Termos no vocabulário        : ${vocabularySize()}`)
  console.log(`  Documentos reindexados       : ${indexResult.documentsProcessed}`)
  console.log('══════════════════════════════════════════════════════')

  process.exit(0)
}

main().catch((err) => {
  console.error('Falha geral na ingestão em larga escala:', err)
  process.exit(1)
})
