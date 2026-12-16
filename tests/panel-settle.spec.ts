/**
 * settle() against a publication that is already under way. The debounce timer removes itself and
 * starts publish(), which first awaits the appender; a settle() called in that window must still
 * wait for the append. The appender here is a gate the test opens, so the window is held open on
 * purpose instead of depending on how busy the machine is.
 */
import { describe, expect, it } from 'vitest'
import { StatusPublisher } from '../src/panel.ts'
import type { Appender } from '../src/panel.ts'

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

describe('StatusPublisher.settle with a publication in flight', () => {
  it('waits for a publication the debounce timer already started', async () => {
    const appended: unknown[] = []
    let open!: (a: Appender) => void
    const gate = new Promise<Appender>(r => { open = r })
    const pub = new StatusPublisher({
      debounceMs: 1,
      appender: gate,
      warn: () => {},
      snapshot: () => ({ status: { root: 'r', at: 0 } as never, session: {} }),
    })
    pub.changed('r')
    // Breakpoint: the timer has fired and publish() is parked on the appender.
    await wait(20)
    let settled = false
    const done = pub.settle().then(() => { settled = true })
    await wait(20)
    // The append has not happened yet, so settle() must not have returned.
    expect(settled).toBe(false)
    open(((_s, _t, data) => { appended.push(data) }) as Appender)
    await done
    expect(appended).toHaveLength(1)
    expect(pub.state.appended).toBe(1)
  })
})
