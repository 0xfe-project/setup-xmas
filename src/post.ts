import * as core from '@actions/core';
import { saveDeps } from './deps.js';

// Post steps exit as soon as the work is done: a pending upload socket must not hold the job.
saveDeps()
  .catch((error: unknown) => core.warning(`setup-xmas: ${error instanceof Error ? error.message : String(error)}`))
  .finally(() => process.exit(0));
