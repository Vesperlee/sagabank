/**
 * The chat window shows replies as plain text, so Markdown the model adds
 * (**bold**, # headings, `code`, - bullets) would show up as literal symbols.
 * toPlainText removes that markup and keeps the words.
 */
export function toPlainText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    // Code fences: drop the ``` lines, keep their contents.
    .replace(/^[ \t]*```[^\n]*\n?/gm, '')
    // Headings and block quotes at the start of a line.
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*#{1,6}[ \t]*$/gm, '')
    .replace(/^[ \t]*>[ \t]?/gm, '')
    // Horizontal rules.
    .replace(/^[ \t]*([-*_])([ \t]*\1){2,}[ \t]*$/gm, '')
    // Bullets ("- item", "* item", "+ item") become "• item".
    .replace(/^([ \t]*)[-*+][ \t]+/gm, '$1• ')
    // Bold / italic / strikethrough markers.
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, '$1$2')
    .replace(/(^|[^\w_])_(?=\S)([^_\n]*?\S)_(?![\w_])/g, '$1$2')
    .replace(/~~(?=\S)([^~\n]*?\S)~~/g, '$1')
    // Any stray bold markers the model left unpaired.
    .replace(/\*\*|__/g, '')
    // Inline code and links: [text](url) → text (url).
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/!?\[([^\]\n]+)\]\((\S+?)\)/g, '$1 ($2)')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
