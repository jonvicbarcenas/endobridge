import { allBiomarkers, referenceRanges } from '../config/referenceRanges'

/** Plain-language helpers for the stepped lab entry form (kept apart from the page for fast refresh and tests). */

export function friendlyValidationMessage(message: string, values?: { weightKg?: string; heightCm?: string }) {
  if (message.startsWith('age')) return 'Enter an age of 18 or older.'
  if (message.startsWith('weightKg')) {
    return values?.weightKg?.trim() ? 'Enter a weight between 20 and 500 kg.' : 'Enter your weight in kg. It is needed for BMI.'
  }
  if (message.startsWith('heightCm')) {
    return values?.heightCm?.trim() ? 'Enter a height between 80 and 250 cm.' : 'Enter your height in cm. It is needed for BMI.'
  }
  if (message.startsWith('bmi')) return 'BMI could not be calculated from these measurements.'
  const biomarkerKey = allBiomarkers.find((key) => message.startsWith(key))
  if (biomarkerKey) {
    const range = referenceRanges[biomarkerKey]
    if (message.endsWith('is required')) return `Enter ${range.label} from your report.`
    if (message.endsWith('outside plausibility bounds')) {
      return `${range.label} looks unusual (expected ${range.plausibilityMin} to ${range.plausibilityMax} ${range.unit}). Check the value and unit on your report.`
    }
    return `${range.label}${message.slice(biomarkerKey.length)}.`
  }
  const friendly = `${message.charAt(0).toUpperCase()}${message.slice(1)}`
  return friendly.endsWith('.') ? friendly : `${friendly}.`
}

export const biomarkerGroups = {
  lipids: ['totalCholesterol', 'hdlC', 'ldlC', 'triglycerides'],
  glucose: ['fastingGlucose', 'hba1c'],
  hormones: ['totalTestosterone', 'tsh', 'freeT3', 'freeT4'],
} as const satisfies Record<string, readonly (typeof allBiomarkers)[number][]>

export const labSteps = [
  { id: 'about', title: 'About you', summary: 'Age, weight, and height for BMI' },
  { id: 'lipids', title: 'Cholesterol & fats', summary: 'Lipid profile' },
  { id: 'glucose', title: 'Blood sugar', summary: 'Fasting glucose and HbA1c' },
  { id: 'hormones', title: 'Hormones & thyroid', summary: 'Testosterone, TSH, free T3, free T4' },
  { id: 'review', title: 'Review', summary: 'Check everything before the questionnaire' },
] as const

export type LabStepId = (typeof labSteps)[number]['id']

/** Which step owns the field a validation message is about. */
export function stepForValidationMessage(message: string): LabStepId {
  if (message.startsWith('age') || message.startsWith('weightKg') || message.startsWith('heightCm') || message.startsWith('bmi')) {
    return 'about'
  }
  const key = allBiomarkers.find((entry) => message.startsWith(entry))
  if (key && (biomarkerGroups.lipids as readonly string[]).includes(key)) return 'lipids'
  if (key && (biomarkerGroups.glucose as readonly string[]).includes(key)) return 'glucose'
  return 'hormones'
}

