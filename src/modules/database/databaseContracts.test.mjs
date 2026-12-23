import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const api = read('../../api/index.ts');
const ui = read('./index.tsx');
const rust = read('../../../src-tauri/src/commands/database.rs');

function literal(node) {
  return ts.isStringLiteral(node) ? node.text : null;
}

function apiKindValues(source) {
  const file = ts.createSourceFile('api.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const alias = file.statements.find(statement => ts.isTypeAliasDeclaration(statement) && statement.name.text === 'DatabaseKind');
  assert.ok(alias && ts.isUnionTypeNode(alias.type), 'DatabaseKind must be an explicit string union');
  return alias.type.types.map(type => ts.isLiteralTypeNode(type) ? literal(type.literal) : null);
}

function uiKindOptions(source) {
  const file = ts.createSourceFile('database.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let declaration;
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    declaration = statement.declarationList.declarations.find(item => item.name.getText(file) === 'KINDS');
    if (declaration) break;
  }
  assert.ok(declaration && declaration.initializer && ts.isArrayLiteralExpression(declaration.initializer));
  return declaration.initializer.elements.map(element => {
    assert.ok(ts.isObjectLiteralExpression(element));
    const fields = new Map(element.properties.filter(ts.isPropertyAssignment).map(property => [property.name.getText(file), literal(property.initializer)]));
    return { value: fields.get('value'), label: fields.get('label') };
  });
}

function rustAllowedKinds(source) {
  const match = source.match(/const\s+ALLOWED_KINDS\s*:\s*\[&str;\s*\d+\]\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(match, 'Rust ALLOWED_KINDS must be present');
  return [...match[1].matchAll(/"([^"]+)"/g)].map(item => item[1]);
}

test('前后端和 Rust 白名单恰好对应七种用户指定数据库', () => {
  const expected = ['mysql', 'oracle', 'sqlserver', 'tidb', 'postgresql', 'dameng', 'kingbase'];
  const labels = ['MySQL', 'Oracle', 'SqlService', 'TiDB', 'PgSQL', '达梦', '人大金仓'];
  const apiKinds = apiKindValues(api);
  const uiKinds = uiKindOptions(ui);
  const rustKinds = rustAllowedKinds(rust);

  assert.deepEqual(apiKinds, expected);
  assert.deepEqual(uiKinds.map(item => item.value), expected);
  assert.deepEqual(uiKinds.map(item => item.label), labels);
  assert.deepEqual(rustKinds, expected);
});

test('驱动清单契约有 API 包装、Rust 命令与宿主注册，不暴露驱动路径', () => {
  const host = read('../../../src-tauri/src/lib.rs');
  assert.match(api, /invoke<DatabaseDriverInventory>\("database_driver_inventory"\)/);
  assert.match(api, /interface DatabaseDriverInventory \{ processBits: number; driverNames: string\[\]; drivers: DatabaseDriverInfo\[\]; \}/);
  assert.match(api, /interface DatabaseDriverInfo \{ name: string; odbcVersion: string \| null; driverVersion: string \| null; apiLevel: string \| null; sqlLevel: string \| null; \}/);
  assert.match(host, /commands::database::database_driver_inventory,/);
  assert.match(rust, /pub async fn database_driver_inventory\(\)/);
  const fields = rust.match(/pub struct DatabaseDriverInventory \{([\s\S]*?)\}/)?.[1];
  assert.ok(fields);
  assert.equal((fields.match(/pub /g) ?? []).length, 3);
  assert.match(fields, /process_bits: u32/);
  assert.match(fields, /driver_names: Vec<String>/);
  assert.match(fields, /drivers: Vec<DatabaseDriverInfo>/);
  const infoFields = rust.match(/pub struct DatabaseDriverInfo \{([\s\S]*?)\}/)?.[1];
  assert.ok(infoFields);
  assert.equal((infoFields.match(/pub /g) ?? []).length, 5);
  assert.match(rust, /driver_attribute\(&driver\.attributes, "DriverODBCVer"\)/);
  assert.match(rust, /driver_attribute\(&driver\.attributes, "DriverVer"\)/);
});

test('事务命令在 API、宿主注册与 Rust 命令三处一致', () => {
  const host = read('../../../src-tauri/src/lib.rs');
  for (const action of ['begin', 'commit', 'rollback']) {
    assert.match(api, new RegExp(`invoke<void>\\("database_transaction_${action}"`));
    assert.match(host, new RegExp(`commands::database::database_transaction_${action},`));
    assert.match(rust, new RegExp(`pub async fn database_transaction_${action}\\(`));
  }
});

test('主键元数据命令在 API、宿主注册与 Rust 命令三处一致', () => {
  const host = read('../../../src-tauri/src/lib.rs');
  assert.match(api, /invoke<string\[\]>\("database_table_primary_keys"/);
  assert.match(host, /commands::database::database_table_primary_keys,/);
  assert.match(rust, /pub async fn database_table_primary_keys\(/);
  assert.match(rust, /conn\s*\.primary_keys\(/);
});

test('单行主键更新命令与参数绑定在 API、宿主注册与 Rust 三处一致', () => {
  const host = read('../../../src-tauri/src/lib.rs');
  assert.match(api, /invoke<number \| null>\("database_update_row", \{ id, schema, table, keyColumns, keyValues, setColumn, setValue \}\)/);
  assert.match(host, /commands::database::database_update_row,/);
  assert.match(rust, /pub async fn database_update_row\(/);
  assert.match(rust, /UPDATE \{table_name\} SET \{set_clause\} WHERE \{where_clause\}/);
  assert.match(rust, /value\.into_parameter\(\)/);
});

test('按主键删除行命令与参数绑定在 API、宿主注册与 Rust 三处一致', () => {
  const host = read('../../../src-tauri/src/lib.rs');
  assert.match(api, /invoke<number \| null>\("database_delete_row", \{ id, schema, table, keyColumns, keyValues \}\)/);
  assert.match(host, /commands::database::database_delete_row,/);
  assert.match(rust, /pub async fn database_delete_row\(/);
  assert.match(rust, /DELETE FROM \{table_name\} WHERE \{where_clause\}/);
});
