import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '../context/auth'
import { DailyLogsPage } from './DailyLogsPage'

const authValue: AuthContextValue = {
  api: {
    listRecordData: vi.fn().mockResolvedValue([]),
  } as unknown as AuthContextValue['api'],
  token: null,
  user: null,
  termsAccepted: true,
  isLoading: false,
  login: vi.fn(),
  register: vi.fn(),
  acceptTerms: vi.fn(),
  logout: vi.fn(),
  recoveryCode: null,
  dismissRecoveryCode: vi.fn(),
  recoverPassword: vi.fn(),
  regenerateRecoveryCode: vi.fn(),
}

beforeEach(() => window.localStorage.clear())
afterEach(cleanup)

function renderPage(value: AuthContextValue = authValue) {
  return render(
    <AuthContext.Provider value={value}>
      <DailyLogsPage />
    </AuthContext.Provider>,
  )
}

function savingAuth(createRecord = vi.fn().mockResolvedValue({})): AuthContextValue {
  return {
    ...authValue,
    token: 'test-token',
    user: { userId: 'user-3', email: 'person@example.com' },
    api: { listRecordData: vi.fn().mockResolvedValue([]), createRecord } as unknown as AuthContextValue['api'],
  }
}

describe('DailyLogsPage', () => {
  it('shows one section per step with Next/Back and keeps chip selections', async () => {
    const user = userEvent.setup()
    renderPage()

    expect(screen.getByRole('heading', { level: 2, name: 'How is today going?' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Body signals' })).toBeInTheDocument()
    expect(screen.getByText('Step 1 of 5')).toBeInTheDocument()

    const noCycleEvent = screen.getByRole('button', { name: 'No cycle event' })
    expect(noCycleEvent).toHaveAttribute('aria-pressed', 'false')
    await user.click(noCycleEvent)
    expect(noCycleEvent).toHaveAttribute('aria-pressed', 'true')

    await user.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByRole('heading', { name: 'Daily rhythm' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('button', { name: 'No cycle event' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('blocks an out-of-range weight on its step and explains how to fix it', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.type(screen.getByLabelText(/^Weight \(kg\)/), '900')
    await user.click(screen.getByRole('button', { name: 'Next' }))

    expect(screen.getByRole('heading', { name: 'Body signals' })).toBeInTheDocument()
    expect(screen.getByText('Enter a weight from 20 to 500 kg, or leave it blank.')).toBeInTheDocument()
    expect(screen.getByLabelText(/^Weight \(kg\)/)).toHaveAttribute('aria-invalid', 'true')

    await user.clear(screen.getByLabelText(/^Weight \(kg\)/))
    await user.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByRole('heading', { name: 'Daily rhythm' })).toBeInTheDocument()
  })

  it('rejects impossible sleep hours before review', async () => {
    const user = userEvent.setup()
    renderPage()
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.type(screen.getByLabelText('Sleep hours'), '30')
    await user.click(screen.getByRole('button', { name: 'Skip to review' }))
    expect(screen.getByText('Enter sleep from 0 to 24 hours, or leave it blank.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /Review/ })).not.toBeInTheDocument()
  })

  it('saves only from the review step, after showing what will be saved', async () => {
    const user = userEvent.setup()
    const createRecord = vi.fn().mockResolvedValue({})
    renderPage(savingAuth(createRecord))

    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.click(screen.getByRole('button', { name: '7h' }))
    await user.click(screen.getByRole('button', { name: 'Skip to review' }))

    expect(screen.getByRole('heading', { name: 'Review today’s log' })).toBeInTheDocument()
    expect(screen.getByText('7 hours')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save daily log' }))

    await waitFor(() => expect(createRecord).toHaveBeenCalledOnce())
    expect(createRecord.mock.calls[0][2]).toMatchObject({ sleepHours: 7, weightKg: null, stressLevel: null })
    expect(await screen.findByText('Daily wellness log saved to your account.')).toBeInTheDocument()
  })

  it('keeps entries and explains when saving fails', async () => {
    const user = userEvent.setup()
    renderPage(savingAuth(vi.fn().mockRejectedValue(new Error('offline'))))

    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.click(screen.getByRole('button', { name: '8h' }))
    await user.click(screen.getByRole('button', { name: 'Skip to review' }))
    await user.click(screen.getByRole('button', { name: 'Save daily log' }))

    expect(await screen.findByText(/could not be saved\. Your entries are kept/)).toBeInTheDocument()
    expect(screen.getByText('8 hours')).toBeInTheDocument()
  })

  it('returns to the same step with entries after leaving the page', async () => {
    const user = userEvent.setup()
    const value = savingAuth()
    const first = renderPage(value)
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.click(screen.getByRole('button', { name: '6h' }))
    first.unmount()

    renderPage(value)
    expect(screen.getByRole('heading', { name: 'Daily rhythm' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '6h' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(/Picking up where you left off/)).toBeInTheDocument()
  })

  describe('calendar', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(2026, 11, 15, 10, 0))
    })
    afterEach(() => vi.useRealTimers())

    /** "December 10" or "10 December", whichever the test machine's locale writes. */
    const dec = (day: number, rest = '') => new RegExp(`(December ${day}|${day} December)${rest}`)

    const pastLog = {
      logId: 'daily-past',
      date: new Date(2026, 11, 8, 12).toISOString(),
      createdAt: new Date(2026, 11, 8, 20).toISOString(),
      foodNotes: '',
      exercise: '',
      sleepHours: 6,
      mood: 'Tired',
      stressLevel: 7,
      cycleEvent: '',
      weightKg: null,
      medicationAdherence: '',
      symptomsNote: '',
    }

    function calendarAuth(createRecord = vi.fn().mockResolvedValue({})): AuthContextValue {
      return {
        ...savingAuth(createRecord),
        api: {
          listRecordData: vi.fn().mockResolvedValue([pastLog]),
          createRecord,
        } as unknown as AuthContextValue['api'],
      }
    }

    it('adds a log for a missed past day, dated that day', async () => {
      const user = userEvent.setup()
      const createRecord = vi.fn().mockResolvedValue({})
      renderPage(calendarAuth(createRecord))

      await user.click(await screen.findByRole('button', { name: dec(10, ', no log') }))
      expect(screen.getByRole('heading', { level: 2, name: /^How was .*(December 10|10 December)\?$/ })).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Next' }))
      await user.click(screen.getByRole('button', { name: '6h' }))
      await user.click(screen.getByRole('button', { name: 'Skip to review' }))
      expect(screen.getByRole('heading', { name: /^Review the log for .*(December 10|10 December)/ })).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Save daily log' }))

      await waitFor(() => expect(createRecord).toHaveBeenCalledOnce())
      const saved = createRecord.mock.calls[0][2]
      expect(new Date(saved.date).getDate()).toBe(10)
      expect(new Date(saved.date).getMonth()).toBe(11)
      expect(saved.sleepHours).toBe(6)
      expect(await screen.findByText(dec(10, ' saved to your account'))).toBeInTheDocument()
      // Back on today once saved.
      expect(screen.getByRole('heading', { level: 2, name: 'How is today going?' })).toBeInTheDocument()
    })

    it('opens a logged day for editing and blocks days that have not happened', async () => {
      const user = userEvent.setup()
      renderPage(calendarAuth())

      expect(await screen.findByRole('button', { name: dec(16) })).toBeDisabled()
      expect(screen.getByRole('button', { name: dec(15, ', today') })).toHaveAttribute('aria-current', 'date')
      expect(screen.getByRole('button', { name: 'Next month' })).toBeDisabled()

      await user.click(screen.getByRole('button', { name: dec(8, ', logged') }))
      expect(screen.getByRole('heading', { level: 2, name: dec(8) })).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Next' }))
      expect(screen.getByRole('button', { name: '6h' })).toHaveAttribute('aria-pressed', 'true')
    })

    it('moves between days with the arrow keys', async () => {
      const user = userEvent.setup()
      renderPage(calendarAuth())
      const today = await screen.findByRole('button', { name: dec(15, ', today') })
      today.focus()
      await user.keyboard('{ArrowLeft}')
      await waitFor(() => expect(screen.getByRole('button', { name: dec(14) })).toHaveFocus())
      await user.keyboard('{ArrowRight}{ArrowRight}')
      // Cannot move past today.
      await waitFor(() => expect(screen.getByRole('button', { name: dec(15, ', today') })).toHaveFocus())
    })
  })

  it('does not claim a resumed draft on a fresh start', () => {
    renderPage()
    expect(screen.queryByText(/Picking up where you left off/)).not.toBeInTheDocument()
  })
})
