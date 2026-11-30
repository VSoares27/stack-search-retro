import natural from 'natural'
import type { Lang } from '../types.js'

const { PorterStemmer, PorterStemmerPt } = natural
export function stem(token: string, lang: Lang): string {
  const stemmer = lang === 'pt' ? PorterStemmerPt : PorterStemmer
  const stemmed = stemmer.stem(token)
  // PorterStemmer reduz use/used/using/uses para "us"; normalizamos para "use"
  // (o pronome literal "us" já é filtrado antes em STOPWORDS_EN)
  if (lang === 'en' && stemmed === 'us') {
    return 'use'
  }
  return stemmed
}

export function stemTokens(tokens: string[], lang: Lang): string[] {
  return tokens.map((token) => stem(token, lang))
}
