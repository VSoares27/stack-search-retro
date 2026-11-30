import express from 'express'
import cors from 'cors'
import './db/schema.js'
import { env } from './config/env.js'
import { searchRouter } from './api/search.js'
import { ingestionRouter } from './api/ingestion.js'
import { documentRouter } from './api/document.js'
import { stopAutoIngest } from './search/autoIngest.js'

const app = express()
app.use(cors())
app.use(express.json())

app.use('/api', searchRouter)
app.use('/api', ingestionRouter)
app.use('/api', documentRouter)

app.get('/health', (_req, res) => res.json({ status: 'ok' }))

const server = app.listen(env.port, () => {
  console.log(`RETRØVA backend rodando em http://localhost:${env.port}`)
})

function shutdown() {
  stopAutoIngest()
  server.closeAllConnections?.()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 500).unref()
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
