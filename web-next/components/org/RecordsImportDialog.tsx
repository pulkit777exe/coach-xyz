'use client'

import { useState } from 'react'
import { Button } from '@/components/9ui/ui/button'
import { Textarea } from '@/components/9ui/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/9ui/ui/dialog'
import { downloadCSV, parseCSV } from '@/lib/csv'

type RecordRow = Record<string, string>

export function parseImportRecords(
  text: string,
  headers: string[],
  required: string[],
  validate: (row: RecordRow) => string | null,
) {
  let records: string[][]
  try {
    records = parseCSV(text.replace(/^\uFEFF/, ''), true)
  } catch {
    return { rows: [], error: 'CSV contains an unclosed quoted field.' }
  }
  const firstRow = records[0]
  if (!firstRow) return { rows: [], error: '' }
  const fields = firstRow.map((field) => field.trim().toLowerCase())
  if (required.some((field) => !fields.includes(field)) || new Set(fields).size !== fields.length) {
    return { rows: [], error: 'Check the required CSV headers and remove duplicate columns.' }
  }
  if (records.length > 101) return { rows: [], error: 'Maximum 100 records per import.' }
  const rows: RecordRow[] = []
  for (const [index, cells] of records.slice(1).entries()) {
    const row = Object.fromEntries(
      headers.map((field) => [field, cells[fields.indexOf(field)]?.trim() ?? '']),
    )
    const error = validate(row)
    if (error) return { rows: [], error: `Row ${index + 1}: ${error}` }
    rows.push(row)
  }
  return { rows, error: '' }
}

export default function RecordsImportDialog({
  label,
  headers,
  required,
  example,
  validate,
  save,
  onSaved,
  disabled = false,
}: {
  label: string
  headers: string[]
  required: string[]
  example: string[]
  validate: (row: RecordRow) => string | null
  save: (row: RecordRow) => Promise<unknown>
  onSaved?: () => Promise<unknown>
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<string[]>([])
  const [finished, setFinished] = useState(false)
  const parsed = parseImportRecords(text, headers, required, validate)

  const close = (next: boolean) => {
    if (busy) return
    setOpen(next)
    if (!next) {
      setText('')
      setOutcome([])
      setFinished(false)
    }
  }

  const run = async () => {
    if (busy || finished || parsed.error || !parsed.rows.length) return
    setBusy(true)
    const messages: string[] = []
    let count = 0
    for (const [index, row] of parsed.rows.entries()) {
      try {
        await save(row)
        count++
      } catch {
        messages.push(
          `Row ${index + 1}: could not confirm the write. Check the saved records before retrying.`,
        )
      }
    }
    messages.unshift(`${count} of ${parsed.rows.length} records saved.`)
    if (count && onSaved) {
      try {
        await onSaved()
      } catch {
        messages.push('Saved records could not be refreshed. Reload the page to see them.')
      }
    }
    setOutcome(messages)
    setFinished(true)
    setBusy(false)
  }

  return (
    <>
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => setOpen(true)}>
        Import {label}
      </Button>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Import {label}</DialogTitle>
            <DialogDescription>
              Fill in the template and paste the CSV below. Rows are saved individually after
              validation.
            </DialogDescription>
          </DialogHeader>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => downloadCSV(`${label}-import.csv`, [headers, example])}
          >
            Download template
          </Button>
          <Textarea
            aria-label={`${label} CSV`}
            rows={8}
            value={text}
            disabled={busy || finished}
            onChange={(event) => setText(event.target.value)}
          />
          {parsed.error ? (
            <p role="alert" className="text-meta text-destructive">
              {parsed.error}
            </p>
          ) : null}
          {outcome.length ? (
            <ul role="status" className="max-h-40 overflow-auto text-meta">
              {outcome.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          ) : (
            <p role="status" className="text-meta">
              {parsed.rows.length} records ready
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => close(false)}>
              {finished ? 'Close' : 'Cancel'}
            </Button>
            <Button
              disabled={busy || finished || !!parsed.error || !parsed.rows.length}
              onClick={run}
            >
              {busy ? 'Saving…' : 'Save records'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
