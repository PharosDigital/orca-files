// Types de i18n.js pour le worker (TypeScript).
export let LANG: 'fr' | 'en'
export function setLang(lang: string): void
export function locale(): 'fr-FR' | 'en-US'
export function t(fr: string, vars?: Record<string, unknown>): string
