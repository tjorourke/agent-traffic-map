// Run demo (five steps) and Ask a question call the app's analyst agent, and its model may cost money.
// A test that starts either calls this first: it stops the run unless the analyst's model is a mock.
// MOCK_MODEL_PATTERN names what counts as one (default: "mock" in the model name);
// ALLOW_REAL_MODEL=1 is the deliberate way past, for someone who means to spend.
export async function mockAnalystOnly(request, base) {
  if (process.env.ALLOW_REAL_MODEL === '1') return 'real model allowed by ALLOW_REAL_MODEL=1'
  const res = await request.get(base + 'api/factory/demo').catch(() => null)
  const d = res && res.ok() ? await res.json().catch(() => ({})) : {}
  const mock = new RegExp(process.env.MOCK_MODEL_PATTERN || 'mock', 'i')
  if (d.analystModel && mock.test(d.analystModel)) return `analyst ${d.analyst} on ${d.analystModel}`
  console.error(`STOPPED before any model call: the analyst ${d.analyst || '(not configured)'} uses the model ${d.analystModel || '(unknown)'}, which is not a mock.`)
  console.error('Point the app at a mock analyst first (scripts/antipatterns/mock-analyst.sh on), or set ALLOW_REAL_MODEL=1 to spend on purpose.')
  process.exit(3)
}
