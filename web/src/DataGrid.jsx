// The one grid every dock tab uses: sticky headers that sort, a row that is one
// click, tabular numbers. A column marked `wide` is left out when the dock is
// too narrow for it (styles.css).
import { useState } from 'react'

const compare = (x, y) => (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y)))
const classes = (c, more) => [c.num && 'num', c.wide && 'wide', more].filter(Boolean).join(' ') || undefined

export default function DataGrid({ columns, rows, rowKey, rowProps, onRow, initialSort = null, label }) {
  const [sort, setSort] = useState(initialSort) // null keeps the order given
  const by = sort && columns.find((c) => c.id === sort[0])
  const list = by ? [...rows].sort((a, b) => compare(by.value(a), by.value(b)) * sort[1] || compare(rowKey(a), rowKey(b))) : rows
  return (
    <div className="grid-scroll">
      <table className="datagrid" aria-label={label}>
        <thead>
          <tr>{columns.map((c) => (
            <th key={c.id} className={classes(c)} aria-sort={sort?.[0] === c.id ? (sort[1] > 0 ? 'ascending' : 'descending') : 'none'}>
              <button data-sort={c.id} onClick={() => setSort((s) => [c.id, s?.[0] === c.id ? -s[1] : c.num ? -1 : 1])}>{c.label}{sort?.[0] === c.id ? (sort[1] > 0 ? ' ↑' : ' ↓') : ''}</button>
            </th>
          ))}</tr>
        </thead>
        <tbody>
          {list.map((r) => {
            const { className = '', ...more } = rowProps?.(r) || {}
            return (
              <tr key={rowKey(r)} {...more} className={`${onRow ? 'go ' : ''}${className}`.trim() || undefined} onClick={onRow && (() => onRow(r))}>
                {columns.map((c) => <td key={c.id} data-col={c.id} className={classes(c, c.tone?.(r))}>{c.cell ? c.cell(r) : c.value(r)}</td>)}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

// The first cell of a row is also a button, so the row works from the keyboard.
export const CellButton = ({ onClick, children }) => <button className="link" onClick={(e) => { e.stopPropagation(); onClick() }}>{children}</button>
