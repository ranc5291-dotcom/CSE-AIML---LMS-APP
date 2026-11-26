import { describe, expect, it } from 'vitest'
import { isLateralStudent, lastLoginOf } from '../utils/studentHelpers'

describe('isLateralStudent', () => {
  it('is true only when entry_type is "lateral"', () => {
    expect(isLateralStudent({ entry_type: 'lateral' })).toBe(true)
  })

  it('ignores case', () => {
    expect(isLateralStudent({ entry_type: 'Lateral' })).toBe(true)
    expect(isLateralStudent({ entry_type: 'LATERAL' })).toBe(true)
  })

  it('is false for regular, empty, null or missing entry_type', () => {
    expect(isLateralStudent({ entry_type: 'regular' })).toBe(false)
    expect(isLateralStudent({ entry_type: '' })).toBe(false)
    expect(isLateralStudent({ entry_type: null })).toBe(false)
    expect(isLateralStudent({})).toBe(false)
    expect(isLateralStudent(null)).toBe(false)
    expect(isLateralStudent(undefined)).toBe(false)
  })
})

describe('admin lateral counts (same logic as AdminDashboard)', () => {
  const students = [
    { id: '1', year: '2nd Year', sem: 'Sem 3', entry_type: 'lateral', usn: null },
    { id: '2', year: '2nd Year', sem: 'Sem 3', entry_type: 'lateral', usn: '1EW24CI001' },
    { id: '3', year: '3rd Year', sem: 'Sem 5', entry_type: 'regular', usn: '1EW23CI010' },
    { id: '4', year: '2nd Year', sem: 'Sem 3', entry_type: null, usn: null },
  ]

  it('counts only flagged lateral students', () => {
    expect(students.filter(isLateralStudent)).toHaveLength(2)
  })

  it('counts USN-pending lateral students', () => {
    expect(students.filter(isLateralStudent).filter((s) => !s.usn)).toHaveLength(1)
  })

  it('counts lateral students per semester', () => {
    const sem3 = students.filter(isLateralStudent).filter((s) => s.sem === 'Sem 3' && s.year === '2nd Year')
    expect(sem3).toHaveLength(2)
  })

  it('a lateral student with empty entry_type is NOT counted (the bug)', () => {
    expect(isLateralStudent(students[3])).toBe(false)
  })
})

describe('lastLoginOf', () => {
  it('uses last_login_at when there is no log', () => {
    const s = { id: 'a', last_login_at: '2026-11-01T10:00:00.000Z' }
    expect(lastLoginOf(s, [])).toBe('2026-11-01T10:00:00.000Z')
  })

  it('returns the newest of last_login_at and the login log', () => {
    const s = { id: 'a', last_login_at: '2026-11-01T10:00:00.000Z' }
    const log = [{ user_id: 'a', logged_in_at: '2026-11-05T09:00:00.000Z' }]
    expect(lastLoginOf(s, log)).toBe('2026-11-05T09:00:00.000Z')
  })

  it('ignores other users and returns null when never logged in', () => {
    const s = { id: 'a' }
    const log = [{ user_id: 'b', logged_in_at: '2026-11-05T09:00:00.000Z' }]
    expect(lastLoginOf(s, log)).toBeNull()
    expect(lastLoginOf(null, log)).toBeNull()
  })
})