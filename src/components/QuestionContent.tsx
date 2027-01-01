"use client";

import type { QuestionTable } from "@/lib/schemas";

interface QuestionContentProps {
  text: string;
  tables?: QuestionTable[];
  className?: string;
}

/**
 * Renders question prose and structured tables strictly as plain React text nodes
 * (never raw HTML / dangerouslySetInnerHTML), preserving text before and after each table.
 */
export function QuestionContent({ text, tables, className }: QuestionContentProps) {
  if (!tables || tables.length === 0) {
    return <p className={className}>{text}</p>;
  }

  const anyBefore = tables.some((t) => Boolean(t.beforeText?.trim()));
  const anyAfter = tables.some((t) => Boolean(t.afterText?.trim()));
  const showFallbackProse = !anyBefore && !anyAfter && Boolean(text.trim());

  return (
    <div className="q-content-blocks">
      {showFallbackProse ? <p className={className}>{text}</p> : null}
      {tables.map((table, tIdx) => (
        <div className="q-table-block" key={tIdx}>
          {table.beforeText?.trim() ? <p className={className}>{table.beforeText}</p> : null}
          <div className="q-table-scroll" role="region" aria-label={`Table ${tIdx + 1}`}>
            <table className="q-data-table">
              <thead>
                <tr>
                  {table.headers.map((header, cIdx) => (
                    <th key={cIdx} scope="col" className={!header.trim() ? "q-cell-blank" : undefined}>
                      {header.trim() ? header : "(blank)"}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {table.headers.map((_, cIdx) => {
                      const cell = row[cIdx] ?? "";
                      const isBlank = !cell.trim();
                      return (
                        <td
                          key={cIdx}
                          className={isBlank ? "q-cell-blank" : undefined}
                          aria-label={isBlank ? `Row ${rIdx + 1}, Column ${cIdx + 1} blank` : undefined}
                        >
                          {isBlank ? "" : cell}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {table.afterText?.trim() ? <p className={className}>{table.afterText}</p> : null}
        </div>
      ))}
    </div>
  );
}
