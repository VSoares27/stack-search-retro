import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { env } from '../config/env.js'

mkdirSync(dirname(env.dbPath), { recursive: true })

const rawDb = new DatabaseSync(env.dbPath, {
  allowBareNamedParameters: true,
  allowUnknownNamedParameters: true,
})

// Wrapper compatível com a interface usada no projeto (pragma, transaction, exec, prepare)
export const db = {
  exec(sql: string): void {
    rawDb.exec(sql)
  },
  prepare(sql: string): StatementSync {
    return rawDb.prepare(sql)
  },
  pragma(sql: string): void {
    rawDb.exec(`PRAGMA ${sql}`)
  },
  transaction<TArgs extends unknown[], TReturn>(
    fn: (...args: TArgs) => TReturn,
  ): (...args: TArgs) => TReturn {
    return (...args: TArgs): TReturn => {
      rawDb.exec('BEGIN IMMEDIATE')
      try {
        const result = fn(...args)
        rawDb.exec('COMMIT')
        return result
      } catch (err) {
        try {
          rawDb.exec('ROLLBACK')
        } catch {
          // ignora erro se não houver transação ativa
        }
        throw err
      }
    }
  },
}

db.pragma('journal_mode = WAL')
db.exec(`
  CREATE TABLE IF NOT EXISTS documents (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id   TEXT UNIQUE NOT NULL,
    title         TEXT NOT NULL,
    body          TEXT NOT NULL DEFAULT '',
    tag           TEXT NOT NULL,
    created_utc   INTEGER NOT NULL,
    score         INTEGER NOT NULL DEFAULT 0,
    answer_count  INTEGER NOT NULL DEFAULT 0,
    link          TEXT NOT NULL,
    lang          TEXT NOT NULL DEFAULT 'en',
    doc_norm      REAL NOT NULL DEFAULT 1.0,
    processed_at  TEXT
  );

  CREATE TABLE IF NOT EXISTS terms (
    term           TEXT PRIMARY KEY,
    display_term   TEXT,
    document_freq  INTEGER NOT NULL DEFAULT 0,
    idf            REAL NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS postings (
    term       TEXT NOT NULL REFERENCES terms(term) ON DELETE CASCADE,
    doc_id     INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    term_freq  INTEGER NOT NULL DEFAULT 1,
    tfidf      REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (term, doc_id)
  );

  CREATE INDEX IF NOT EXISTS idx_postings_term ON postings(term);
  CREATE INDEX IF NOT EXISTS idx_documents_tag ON documents(tag);
`)

// Migrações seguras para tabelas existentes
try {
  db.exec(`ALTER TABLE documents ADD COLUMN doc_norm REAL NOT NULL DEFAULT 1.0;`)
} catch {
  // Coluna já existe
}
try {
  db.exec(`ALTER TABLE terms ADD COLUMN idf REAL NOT NULL DEFAULT 0;`)
} catch {
  // Coluna já existe
}
try {
  db.exec(`ALTER TABLE terms ADD COLUMN display_term TEXT;`)
} catch {
  // Coluna já existe
}
try {
  db.exec(`ALTER TABLE postings ADD COLUMN term_freq INTEGER NOT NULL DEFAULT 1;`)
} catch {
  // Coluna já existe
}
try {
  db.exec(`ALTER TABLE postings ADD COLUMN tfidf REAL NOT NULL DEFAULT 0;`)
} catch {
  // Coluna já existe
}

const statementCache = new Map<string, StatementSync>()
export function getCachedStatement(sql: string): StatementSync {
  let stmt = statementCache.get(sql)
  if (!stmt) {
    stmt = db.prepare(sql)
    statementCache.set(sql, stmt)
  }
  return stmt
}
