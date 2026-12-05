import { test } from 'node:test'
import { expect } from './expect.js'
import { cleanProvider, providerInfo } from '../core/providers.js'

test('known providers have a name, a letter and a colour', () => {
  expect(providerInfo("claude")).toEqual({ id: "claude", name: "Claude", letter: "C", color: "#C15F3C", icon: "claude" })
  expect(providerInfo('codex').name).toBe('Codex')
  expect(providerInfo('gemini').letter).toBe('G')
})

test('an unknown provider gets a name-based badge, and bad ids fall back to Claude', () => {
  const p = providerInfo('acme-ai')
  expect(p.name).toBe('Acme-ai')
  expect(p.letter).toBe('A')
  expect(p.color).toMatch(/^hsl\(/)
  expect(providerInfo(undefined).id).toBe('claude')
  expect(cleanProvider('../etc')).toBe('claude')
  expect(cleanProvider('<b>')).toBe('claude')
})
