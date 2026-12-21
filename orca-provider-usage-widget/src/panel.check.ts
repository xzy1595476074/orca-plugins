// `orca plugin check` renders the panel once per scenario with the real worker on a fresh host.
// No keys are seeded, so the worker returns missing_key without making network calls.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  fresh: {}
})
