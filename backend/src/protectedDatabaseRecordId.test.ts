import { describe, expect, it } from 'vitest'
import { dataRecordId } from './protectedDatabase'

describe('dataRecordId', () => {
  it('prefers a specific entry id over session id for session-linked records', () => {
    expect(
      dataRecordId({
        entryId: 'symptom-acne',
        sessionId: 'session-with-five-symptoms',
        symptomKey: 'acne',
      }),
    ).toBe('symptom-acne')
  })

  it('keys a reminder delivery by its own id, not the medication it was for', () => {
    expect(dataRecordId({ deliveryId: 'push|med-1|2026-12-06T08:00:00.000Z', medId: 'med-1' })).toBe(
      'push|med-1|2026-12-06T08:00:00.000Z',
    )
    expect(dataRecordId({ medId: 'med-1', name: 'Metformin' })).toBe('med-1')
  })
})
