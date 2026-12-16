/** Bind a language once, then pick between the Chinese and English wording of one string. */
export const tr = (lang) => (zh, en) => lang === 'en' ? en : zh;
