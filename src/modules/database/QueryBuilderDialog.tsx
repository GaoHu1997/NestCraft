import { useEffect, useMemo, useState } from "react";
import { Modal } from "@/components/ui";
import type { DatabaseColumn, DatabaseKind, DatabaseTable } from "@/api";
import {
  buildSelectQuery, FILTER_OPERATORS, MAX_QUERY_LIMIT, queryDialect,
  type QueryFilter, type QueryFilterOperator, type QueryValueKind,
} from "./queryBuilder";

const errText = (error: unknown) => error instanceof Error ? error.message : String(error);
const tableKeyOf = (table: DatabaseTable) => `${table.schema}\u0000${table.name}`;

export function QueryBuilderDialog({ kind, tables, initialTable, loadColumns, busy, onApply, onClose }: {
  kind: DatabaseKind;
  tables: DatabaseTable[];
  initialTable: DatabaseTable | null;
  loadColumns: (schema: string, table: string) => Promise<DatabaseColumn[]>;
  busy: boolean;
  onApply: (sql: string) => void;
  onClose: () => void;
}) {
  const [tableKey, setTableKey] = useState(() => {
    const initial = initialTable && tables.some(table => tableKeyOf(table) === tableKeyOf(initialTable)) ? initialTable : tables[0];
    return initial ? tableKeyOf(initial) : "";
  });
  const table = useMemo(() => tables.find(item => tableKeyOf(item) === tableKey) ?? null, [tables, tableKey]);
  const [tableColumns, setTableColumns] = useState<DatabaseColumn[] | null>(null);
  const [columnsLoading, setColumnsLoading] = useState(false);
  const [columnsError, setColumnsError] = useState("");
  const [selectedColumns, setSelectedColumns] = useState<string[]>([]);
  const [filters, setFilters] = useState<QueryFilter[]>([]);
  const [orderColumn, setOrderColumn] = useState("");
  const [orderDescending, setOrderDescending] = useState(false);
  const [limit, setLimit] = useState("100");
  const dialect = queryDialect(kind);

  useEffect(() => {
    setTableColumns(null);
    setColumnsError("");
    setSelectedColumns([]);
    setFilters([]);
    setOrderColumn("");
    if (!table) return;
    let alive = true;
    setColumnsLoading(true);
    void loadColumns(table.schema, table.name)
      .then(columns => {
        if (!alive) return;
        setTableColumns(columns);
        setSelectedColumns(columns.map(column => column.name));
      })
      .catch(error => { if (alive) setColumnsError(errText(error)); })
      .finally(() => { if (alive) setColumnsLoading(false); });
    return () => { alive = false; };
  }, [tableKey, loadColumns]); // eslint-disable-line react-hooks/exhaustive-deps

  const columnNames = useMemo(() => (tableColumns ?? []).map(column => column.name), [tableColumns]);
  const addFilter = () => {
    const column = columnNames[0];
    if (!column) return;
    setFilters(current => [...current, { column, operator: "=", value: "", valueKind: "text", join: current.length ? "AND" : "AND" }]);
  };
  const updateFilter = (index: number, patch: Partial<QueryFilter>) => {
    setFilters(current => current.map((item, position) => position === index ? { ...item, ...patch } : item));
  };
  const removeFilter = (index: number) => setFilters(current => current.filter((_, position) => position !== index));
  const toggleColumn = (name: string) => setSelectedColumns(current => current.includes(name) ? current.filter(item => item !== name) : [...current, name]);

  const result = useMemo(() => {
    if (!table || !tableColumns) return { sql: "", error: "" };
    const parsedLimit = Number(limit);
    try {
      const sql = buildSelectQuery(dialect, { schema: table.schema, name: table.name, columns: columnNames }, {
        columns: selectedColumns,
        filters,
        orderBy: orderColumn ? [{ column: orderColumn, descending: orderDescending }] : [],
        limit: parsedLimit,
      });
      return { sql, error: "" };
    } catch (error) {
      return { sql: "", error: errText(error) };
    }
  }, [table, tableColumns, dialect, columnNames, selectedColumns, filters, orderColumn, orderDescending, limit]);

  const noTables = !tables.length;
  return <Modal title="查询构造器" onClose={onClose} width={720}
    footer={<><span className="db-qb-foot-note">仅生成 SQL 并写入当前查询标签，不直接执行、不写入数据库。</span><span className="grow" /><button className="btn" type="button" onClick={onClose}>取消</button><button className="btn primary" type="button" disabled={!result.sql || busy} title={busy ? "当前标签正在执行，暂不能覆盖" : "把生成的 SQL 写入当前标签草稿"} onClick={() => result.sql && onApply(result.sql)}>覆盖当前标签</button></>}>
    <div className="db-qb-form">
      {noTables && <div className="db-inline-error" role="alert">当前数据源没有可查询的表或视图。</div>}
      <div className="db-qb-grid">
        <label className="db-qb-field"><span>目标表</span>
          <select className="input" value={tableKey} disabled={noTables} onChange={event => setTableKey(event.target.value)}>
            {!tables.length && <option value="">无可选表</option>}
            {tables.map(item => <option key={tableKeyOf(item)} value={tableKeyOf(item)}>{item.schema ? `${item.schema}.${item.name}` : item.name}</option>)}
          </select>
        </label>
        <label className="db-qb-field"><span>最大行数（1–{MAX_QUERY_LIMIT}）</span>
          <input className="input" inputMode="numeric" value={limit} onChange={event => setLimit(event.target.value)} />
        </label>
        <label className="db-qb-field"><span>排序字段</span>
          <select className="input" value={orderColumn} disabled={!columnNames.length} onChange={event => setOrderColumn(event.target.value)}>
            <option value="">不排序</option>
            {columnNames.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label className="db-qb-field"><span>排序方向</span>
          <select className="input" value={orderDescending ? "desc" : "asc"} disabled={!orderColumn} onChange={event => setOrderDescending(event.target.value === "desc")}>
            <option value="asc">升序（ASC）</option>
            <option value="desc">降序（DESC）</option>
          </select>
        </label>
      </div>
      <div className="db-qb-section">
        <div className="db-qb-section-head"><b>输出字段</b><small>{selectedColumns.length}/{columnNames.length}</small><span className="grow" /><button className="btn sm" type="button" disabled={!columnNames.length} onClick={() => setSelectedColumns(columnNames)}>全选</button><button className="btn sm" type="button" disabled={!selectedColumns.length} onClick={() => setSelectedColumns([])}>清空</button></div>
        {columnsLoading ? <div className="db-qb-note">正在读取字段结构…</div>
          : columnsError ? <div className="db-inline-error" role="alert">读取字段失败：{columnsError}</div>
          : columnNames.length ? <div className="db-qb-columns">{tableColumns?.map(column => <label key={column.name} className="db-qb-column"><input type="checkbox" checked={selectedColumns.includes(column.name)} onChange={() => toggleColumn(column.name)} /><span>{column.name}</span><small>{column.dataType}</small></label>)}</div>
          : <div className="db-qb-note">该表没有可选择的字段。</div>}
      </div>
      <div className="db-qb-section">
        <div className="db-qb-section-head"><b>过滤条件</b><small>{filters.length} 条</small><span className="grow" /><button className="btn sm" type="button" disabled={!columnNames.length || filters.length >= 20} onClick={addFilter}>添加条件</button></div>
        {filters.length ? <div className="db-qb-filters">{filters.map((filter, index) => {
          const noValue = filter.operator === "IS NULL" || filter.operator === "IS NOT NULL";
          return <div className="db-qb-filter" key={index}>
            <select className="input db-qb-join" aria-label="条件连接" value={filter.join} disabled={index === 0} onChange={event => updateFilter(index, { join: event.target.value as "AND" | "OR" })}>
              <option value="AND">AND</option>
              <option value="OR">OR</option>
            </select>
            <select className="input db-qb-filter-column" aria-label="过滤字段" value={filter.column} onChange={event => updateFilter(index, { column: event.target.value })}>
              {columnNames.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
            <select className="input db-qb-filter-operator" aria-label="过滤运算符" value={filter.operator} onChange={event => {
              const operator = event.target.value as QueryFilterOperator;
              updateFilter(index, { operator, valueKind: operator === "LIKE" || operator === "NOT LIKE" ? "text" : filter.valueKind });
            }}>
              {FILTER_OPERATORS.map(operator => <option key={operator} value={operator}>{operator}</option>)}
            </select>
            {!noValue && <>
              <select className="input db-qb-filter-kind" aria-label="值类型" value={filter.valueKind} disabled={filter.operator === "LIKE" || filter.operator === "NOT LIKE"} onChange={event => updateFilter(index, { valueKind: event.target.value as QueryValueKind })}>
                <option value="text">文本</option><option value="number">数字</option><option value="boolean">布尔</option>
              </select>
              <input className="input db-qb-filter-value" aria-label="过滤值" placeholder={filter.operator === "IN" || filter.operator === "NOT IN" ? "多个值用逗号分隔" : filter.valueKind === "boolean" ? "true / false" : "过滤值"} value={filter.value} onChange={event => updateFilter(index, { value: event.target.value })} />
            </>}
            <button className="btn sm" type="button" aria-label="删除条件" onClick={() => removeFilter(index)}>删除</button>
          </div>;
        })}</div> : <div className="db-qb-note">没有过滤条件，将查询全部行（受最大行数限制）。</div>}
      </div>
      <div className="db-qb-section">
        <div className="db-qb-section-head"><b>生成的 SQL</b><small>{dialect === "mysql" ? "MySQL / TiDB" : dialect === "postgres" ? "PostgreSQL / 人大金仓" : dialect === "mssql" ? "SQL Server" : "Oracle / 达梦"} 方言</small></div>
        {result.error ? <div className="db-inline-error" role="alert">{result.error}</div> : <pre className="db-qb-preview" aria-label="生成的 SQL">{result.sql}</pre>}
      </div>
    </div>
  </Modal>;
}
