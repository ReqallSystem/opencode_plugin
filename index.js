// One export for both majors: OpenCode 2 calls setup(), OpenCode 1 (1.18.29+) calls server().
import { createServer } from './src/v1.js';
import { createSetup } from './src/v2.js';

export default {
  id: 'reqall',
  setup: createSetup(),
  server: createServer(),
};
