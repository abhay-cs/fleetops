import { env } from 'cloudflare:workers'
import { getTableColumns, getTableName } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { allTables } from '../../worker/db/schema'

async function sqlColumns(table: string) {
  const { results } = await env.DB.prepare(`SELECT name, "notnull" AS nn, pk FROM pragma_table_info(?)`)
    .bind(table)
    .all<{ name: string; nn: number; pk: number }>()
  return results
}

describe('migrations ↔ Drizzle schema', () => {
  it('creates exactly the tables Drizzle knows about', async () => {
    const { results } = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'
       ORDER BY name`,
    ).all<{ name: string }>()
    expect(results.map((r) => r.name)).toEqual(Object.keys(allTables).sort())
    expect(results).toHaveLength(62) // 18 from 0001 + 6 from 0002 + 1 from 0003 + 4 from 0005 + 1 from 0006 + 6 from 0007 + 3 from 0011 + 3 from 0013 + 10 from 0014 + 1 from 0015 + 1 from 0017 + 5 from 0020 + 2 from 0022 + 1 from 0023
  })

  for (const [name, table] of Object.entries(allTables)) {
    it(`${name}: same columns and NOT NULL-ness`, async () => {
      expect(getTableName(table)).toBe(name)
      const sqlCols = await sqlColumns(name)
      const drizzleCols = Object.values(getTableColumns(table))

      expect(drizzleCols.map((c) => c.name).sort()).toEqual(sqlCols.map((c) => c.name).sort())
      for (const col of drizzleCols) {
        const s = sqlCols.find((c) => c.name === col.name)!
        // SQLite reports TEXT PRIMARY KEY as nullable; Drizzle marks primary keys not-null.
        const sqlNotNull = s.nn === 1 || (s.pk > 0 && col.primary)
        expect({ col: col.name, notNull: col.notNull }).toEqual({ col: col.name, notNull: sqlNotNull })
      }
    })
  }

  it('enforces the partial unique index on active unit numbers', async () => {
    const insert = (id: string, activeTo: string | null) =>
      env.DB.prepare(`INSERT INTO units (id, unit_number, kind, active_to) VALUES (?, '2021', 'truck', ?)`)
        .bind(id, activeTo)
        .run()
    await insert('a', '2024-01-01') // retired
    await insert('b', null) // reuse of the number is allowed
    await expect(insert('c', null)).rejects.toThrow(/UNIQUE/)
  })
})
