import { vi } from 'vitest'
import { createAccessFixture } from './mcp-access-fixture'
export { accessOwner, accessOther } from './mcp-access-fixture'
export const accessFixture = (databaseUrl?: string) => createAccessFixture(databaseUrl, (name, value) => vi.stubGlobal(name, value))
