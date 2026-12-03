const elapsed = async (run: () => Promise<unknown>): Promise<number> => {
  const start = performance.now()
  await run()
  return performance.now() - start
}

export const excess = async (
  check: () => Promise<unknown>,
  baseline: () => Promise<unknown>,
  factor: number,
  slack: number,
): Promise<number> => {
  const rounds: number[] = []
  for (let round = 0; round < 8; round += 1) {
    let base = 0
    for (let repeat = 0; repeat < 4; repeat += 1) base += await elapsed(baseline)
    const took = await elapsed(check)
    if (round > 0) rounds.push(took / ((base / 4) * factor + slack))
  }
  return rounds.sort((a, b) => a - b)[3] as number
}
