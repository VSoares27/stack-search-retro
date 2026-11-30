import { useEffect, useMemo, useState } from 'react'
import type { StackOverflowResult, SortOption, RetrievalModel } from '../types'
import SearchBar from './SearchBar'
import SearchButton from './SearchButton'
import ResultsList from './ResultsList'
import Sidebar from './Sidebar'
import AcademicPanel from './AcademicPanel'

interface ResultsScreenProps {
  query: string
  submittedQuery: string
  onQueryChange: (value: string) => void
  onSubmit: () => void
  results: StackOverflowResult[]
  totalIndexed: number
  queryTimeMs: number
  isDemoMode: boolean
  isSearching: boolean
  /** true enquanto o backend está coletando documentos em background */
  isAutoIngesting?: boolean
  parsedQuery?: string
  retrievalModel?: RetrievalModel
  onModelChange?: (model: RetrievalModel) => void
  onViewDetails: (result: StackOverflowResult) => void
  onCorpusUpdated?: (newTotal: number) => void
}

function sortResults(results: StackOverflowResult[], sortBy: SortOption): StackOverflowResult[] {
  const sorted = [...results]
  switch (sortBy) {
    case 'date':
      return sorted.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    case 'score':
      return sorted.sort((a, b) => b.score - a.score)
    case 'comments':
      return sorted.sort((a, b) => b.comments - a.comments)
    case 'relevance':
    default:
      return sorted.sort((a, b) => {
        if (a.similarityScore !== undefined && b.similarityScore !== undefined) {
          if (b.similarityScore !== a.similarityScore) return b.similarityScore - a.similarityScore
        }
        if (b.relevance !== a.relevance) return b.relevance - a.relevance
        return b.score - a.score
      })
  }
}

export default function ResultsScreen({
  query,
  submittedQuery,
  onQueryChange,
  onSubmit,
  results,
  totalIndexed,
  queryTimeMs,
  isDemoMode,
  isSearching,
  isAutoIngesting = false,
  parsedQuery,
  retrievalModel = 'tfidf',
  onModelChange,
  onViewDetails,
  onCorpusUpdated,
}: ResultsScreenProps) {
  const [sortBy, setSortBy] = useState<SortOption>('relevance')
  const [activeTag, setActiveTag] = useState<string | null>(null)
  useEffect(() => setActiveTag(null), [results])

  const tags = useMemo(
    () => Array.from(new Set(results.map((r) => r.tag))),
    [results],
  )

  const filteredResults = useMemo(() => {
    const filtered = activeTag
      ? results.filter((r) => r.tag === activeTag)
      : results
    return sortResults(filtered, sortBy)
  }, [results, activeTag, sortBy])

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <div className="mb-8 flex flex-col gap-3 sm:flex-row">
        <div className="flex-1">
          <SearchBar value={query} onChange={onQueryChange} onSubmit={onSubmit} />
        </div>
        <SearchButton onClick={onSubmit} disabled={isSearching || query.trim().length === 0} label={isSearching ? 'BUSCANDO...' : 'BUSCAR'} className="sm:w-auto" />
      </div>

      <p className="mb-2 font-mono text-sm text-cream/70">
        {isSearching ? (
          'Consultando o índice invertido...'
        ) : (
          <>
            Exibindo resultados para{' '}
            <span className="font-bold text-yellow">"{submittedQuery}"</span>
            {' '}via{' '}
            <span className={retrievalModel === 'tfidf' ? 'text-yellow font-bold' : 'text-pink font-bold'}>
              {retrievalModel === 'tfidf' ? 'TF-IDF (Espaço Vetorial)' : 'Modelo Booleano'}
            </span>
          </>
        )}
      </p>

      {isDemoMode && !isSearching && (
        <p className="mb-6 inline-block border-2 border-ink bg-yellow px-3 py-1 font-pixel text-[9px] text-ink">
          MODO DEMONSTRAÇÃO — backend offline, exibindo dados de exemplo
        </p>
      )}
      {isAutoIngesting && !isDemoMode && !isSearching && (
        <p className="mb-6 inline-flex max-w-full flex-wrap items-center gap-2 border-2 border-cyan bg-panel2 px-3 py-1 font-pixel text-[9px] text-cyan animate-pulse">
          ◈ EXPANDINDO CORPUS — coletando mais documentos do Stack Overflow em background...
        </p>
      )}
      {!isDemoMode && !isAutoIngesting && <div className="mb-6" />}

      <div className="mb-6">
        <AcademicPanel
          lastQuery={submittedQuery}
          lastParsedQuery={parsedQuery}
          lastResultsFound={isSearching ? undefined : results.length}
          retrievalModel={retrievalModel}
          onModelChange={onModelChange}
        />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[260px_1fr]">
        <Sidebar
          tags={tags}
          activeTag={activeTag}
          onTagChange={setActiveTag}
          sortBy={sortBy}
          onSortChange={setSortBy}
          totalIndexed={totalIndexed}
          resultsFound={filteredResults.length}
          queryTimeMs={queryTimeMs}
          retrievalModel={retrievalModel}
          onModelChange={onModelChange}
          onCorpusUpdated={onCorpusUpdated}
        />

        <main className="min-w-0">
          <ResultsList results={filteredResults} query={submittedQuery} onViewDetails={onViewDetails} />
        </main>
      </div>
    </div>
  )
}
