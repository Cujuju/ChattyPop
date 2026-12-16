import type { UpdateChannel as UpdaterChannel, UpdateStatus as UpdaterStatus } from '@cujuju/electron-updates';
import { expectTypeOf, it } from 'vitest';
import type { UpdateStatus } from '@shared/desktop';
import type { UpdateChannel } from '@shared/updateFeed';

// Shared code declares these so browser code never type-imports the Node-only updater; pnpm typecheck fails on drift.
it('shared update types match the updater', () => {
  expectTypeOf<UpdateStatus>().toEqualTypeOf<UpdaterStatus>();
  expectTypeOf<UpdateChannel>().toEqualTypeOf<UpdaterChannel>();
});
