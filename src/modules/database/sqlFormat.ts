const BREAK_KEYWORDS = /\s+(from|where|and|or|group by|order by|limit|having|left join|right join|inner join|outer join|join)\s+/gi;

function formatOutsideQuotes(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s*(<>|>=|<=|=)\s*/g, " $1 ")
    .replace(BREAK_KEYWORDS, "\n$1 ");
}

export function formatSqlText(sql: string): string {
  let output = "";
  let chunk = "";
  let quote: "'" | '"' | null = null;
  const flush = () => {
    if (chunk) output += formatOutsideQuotes(chunk);
    chunk = "";
  };
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index];
    if (quote) {
      output += char;
      if (char === quote) {
        if (sql[index + 1] === quote) {
          output += sql[index + 1];
          index += 1;
        } else quote = null;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      flush();
      quote = char;
      output += char;
    } else chunk += char;
  }
  flush();
  return output.replace(/^\s+|\s+$/g, "").replace(/\n+/g, "\n");
}
