// The scripted runner stands in for Claude Code in demos and test servers (DASHED_FAKE_RUNNER=1) and in every process under
// npm test (DASHED_TEST_ISOLATION=1, set only by tests/helpers/isolation.mjs), so a test can never start the real, signed-in
// claude.exe: not for a run, not for the usage poller, not for the skill probe. Production sets neither variable.
export function scriptedRunner(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DASHED_FAKE_RUNNER === '1' || env.DASHED_TEST_ISOLATION === '1';
}
