/** Language of text shown in the conversation (tool results, notices, slash-command output); follows `config.language`. */
export type Lang = 'zh' | 'en'

/** Bind a language once, then pick between the Chinese and English wording of one string. */
export const tr = (lang: Lang) => (zh: string, en: string): string => lang === 'en' ? en : zh
