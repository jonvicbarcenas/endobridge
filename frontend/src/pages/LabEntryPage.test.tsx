import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthContext, type AuthContextValue } from '../context/auth'
import { SessionDraftContext, type SessionDraftContextValue } from '../context/sessionDraft'
import { DRAFT_TTL_MS } from '../hooks/usePersistentState'
import { LabEntryPage } from './LabEntryPage'
import { friendlyValidationMessage, stepForValidationMessage } from './labEntrySteps'

function authValue(user: AuthContextValue['user'] = null): AuthContextValue {
  return {
    api: {
      listRecordData: vi.fn().mockResolvedValue([]),
    } as unknown as AuthContextValue['api'],
    token: null,
    user,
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
}

const draftValue: SessionDraftContextValue = {
  draft: null,
  setDraft: vi.fn(),
  clearDraft: vi.fn(),
}

beforeEach(() => window.localStorage.clear())
afterEach(cleanup)

function renderLabEntryPage(user: AuthContextValue['user'] = null) {
  return render(
    <AuthContext.Provider value={authValue(user)}>
      <SessionDraftContext.Provider value={draftValue}>
        <MemoryRouter>
          <LabEntryPage />
        </MemoryRouter>
      </SessionDraftContext.Provider>
    </AuthContext.Provider>,
  )
}

const stepValues: [string, string][][] = [
  [['Age', '28'], ['Weight in kilograms', '65'], ['Height in centimeters', '160']],
  [['Total cholesterol', '190'], ['HDL-C (good cholesterol)', '55'], ['LDL-C (bad cholesterol)', '110'], ['Triglycerides', '130']],
  [['Fasting glucose', '94'], ['HbA1c', '5.3']],
  [['Total testosterone', '55'], ['TSH', '2'], ['Free T3', '3'], ['Free T4', '1.2']],
]
const nextLabels = ['Next: Cholesterol & fats', 'Next: Blood sugar', 'Next: Hormones & thyroid', 'Next: Review']

describe('LabEntryPage', () => {
  it('starts on an empty About you step and shows only that step’s fields', () => {
    renderLabEntryPage()

    expect(screen.getByRole('heading', { name: 'About you' })).toBeInTheDocument()
    expect(screen.getByLabelText('Age')).toHaveValue(null)
    expect(screen.getByLabelText('Weight in kilograms')).toHaveValue(null)
    expect(screen.getByLabelText('Height in centimeters')).toHaveValue(null)
    expect(screen.getByLabelText('BMI auto-calculated')).toHaveValue('')
    // Later steps are not rendered yet.
    expect(screen.queryByLabelText('LDL-C (bad cholesterol)')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Fasting insulin')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('AMH')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Continue to questionnaire' })).not.toBeInTheDocument()
  })

  it('blocks Next on invalid input, links errors to fields, and focuses the first one', async () => {
    const user = userEvent.setup()
    renderLabEntryPage()

    await user.type(screen.getByLabelText('Age'), '12')
    await user.click(screen.getByRole('button', { name: nextLabels[0] }))

    const ageInput = screen.getByLabelText('Age')
    await waitFor(() => expect(ageInput).toHaveFocus())
    expect(ageInput).toHaveAttribute('aria-invalid', 'true')
    const summary = screen.getByRole('alert')
    expect(summary).toHaveTextContent('Fix 3 fields to continue')
    expect(summary).toHaveTextContent('Enter an age of 18 or older.')
    expect(summary).not.toHaveTextContent('weightKg')
    // Still on the same step.
    expect(screen.getByRole('heading', { name: 'About you' })).toBeInTheDocument()

    await user.click(within(summary).getByRole('link', { name: 'Enter your height in cm. It is needed for BMI.' }))
    await waitFor(() => expect(screen.getByLabelText('Height in centimeters')).toHaveFocus())
  })

  it('keeps entered values when moving Back and Next between steps', async () => {
    const user = userEvent.setup()
    renderLabEntryPage()

    for (const [label, value] of stepValues[0]) await user.type(screen.getByLabelText(label), value)
    await user.click(screen.getByRole('button', { name: nextLabels[0] }))
    await user.type(screen.getByLabelText('Total cholesterol'), '190')
    await user.click(screen.getByRole('button', { name: 'Back' }))

    expect(screen.getByLabelText('Age')).toHaveValue(28)
    expect(screen.getByLabelText('Weight in kilograms')).toHaveValue(65)
    await user.click(screen.getByRole('button', { name: nextLabels[0] }))
    expect(screen.getByLabelText('Total cholesterol')).toHaveValue(190)
  })

  it('reviews every value, then submits the fixed ten-value panel', async () => {
    const user = userEvent.setup()
    vi.mocked(draftValue.setDraft).mockClear()
    renderLabEntryPage()

    for (const [index, values] of stepValues.entries()) {
      for (const [label, value] of values) await user.type(screen.getByLabelText(label), value)
      await user.click(screen.getByRole('button', { name: nextLabels[index] }))
    }

    expect(screen.getByRole('heading', { name: 'Review' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit Blood sugar' })).toBeInTheDocument()
    expect(draftValue.setDraft).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Continue to questionnaire' }))

    expect(draftValue.setDraft).toHaveBeenCalledOnce()
    const draft = vi.mocked(draftValue.setDraft).mock.calls[0][0]
    expect(draft.input.panelVersion).toBe('fixed-ten')
    expect(draft.input.glucoseTest).toBeUndefined()
    expect(Object.keys(draft.input.biomarkers)).toEqual([
      'totalTestosterone', 'triglycerides', 'fastingGlucose', 'totalCholesterol',
      'hdlC', 'ldlC', 'tsh', 'freeT3', 'freeT4', 'hba1c',
    ])
  })

  it('resumes a saved draft on the step the user left, and drops drafts older than 7 days', async () => {
    const user = userEvent.setup()
    const account = { userId: 'user-1', email: 'person@example.com' }
    const first = renderLabEntryPage(account)
    for (const [label, value] of stepValues[0]) await user.type(screen.getByLabelText(label), value)
    await user.click(screen.getByRole('button', { name: nextLabels[0] }))
    first.unmount()

    renderLabEntryPage(account)
    expect(screen.getByRole('heading', { name: 'Cholesterol & fats' })).toBeInTheDocument()
    expect(screen.getByText(/Picking up where you left off/)).toBeInTheDocument()
    cleanup()

    const stored = JSON.parse(window.localStorage.getItem('endobridge.draft.lab.user-1')!)
    stored.savedAt = new Date(Date.now() - DRAFT_TTL_MS - 60_000).toISOString()
    window.localStorage.setItem('endobridge.draft.lab.user-1', JSON.stringify(stored))
    renderLabEntryPage(account)
    expect(screen.getByRole('heading', { name: 'About you' })).toBeInTheDocument()
    expect(screen.getByLabelText('Age')).toHaveValue(null)
  })
})

describe('lab entry step helpers', () => {
  it('maps validation messages to the step that owns the field', () => {
    expect(stepForValidationMessage('age must be 18 or older')).toBe('about')
    expect(stepForValidationMessage('ldlC is required')).toBe('lipids')
    expect(stepForValidationMessage('hba1c is required')).toBe('glucose')
    expect(stepForValidationMessage('tsh is required')).toBe('hormones')
  })

  it('writes plain messages for empty and out-of-range values', () => {
    expect(friendlyValidationMessage('weightKg must be between 20 and 500', { weightKg: '' })).toBe('Enter your weight in kg. It is needed for BMI.')
    expect(friendlyValidationMessage('weightKg must be between 20 and 500', { weightKg: '900' })).toBe('Enter a weight between 20 and 500 kg.')
    expect(friendlyValidationMessage('ldlC is required')).toBe('Enter LDL-C (bad cholesterol) from your report.')
    expect(friendlyValidationMessage('ldlC outside plausibility bounds')).toMatch(/looks unusual/)
  })
})
