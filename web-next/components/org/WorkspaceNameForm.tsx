'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/9ui/ui/button'
import { Input } from '@/components/9ui/ui/input'
import { renameOrganization } from '@/lib/org/overview'
import { toCoachAIError } from '@/lib/errors'

export default function WorkspaceNameForm({
  auth0Id,
  initialName,
}: {
  auth0Id: string
  initialName: string
}) {
  const router = useRouter()
  const [name, setName] = useState(initialName)
  const [savedName, setSavedName] = useState(initialName)
  const [isSaving, setIsSaving] = useState(false)
  const [message, setMessage] = useState('')

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setIsSaving(true)
    setMessage('')
    try {
      const result = await renameOrganization(auth0Id, name.trim())
      setSavedName(result.organization.name)
      setName(result.organization.name)
      setMessage('Workspace name saved.')
      router.refresh()
    } catch (error) {
      setMessage(toCoachAIError(error).message)
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <form onSubmit={save} className="mt-5 space-y-2">
      <label htmlFor="workspace-name" className="text-body font-medium">
        Workspace name
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id="workspace-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={120}
          disabled={isSaving}
          className="min-w-0 flex-1"
        />
        <Button type="submit" disabled={isSaving || !name.trim() || name.trim() === savedName}>
          {isSaving ? 'Saving…' : 'Save name'}
        </Button>
      </div>
      {message ? (
        <p role="status" className="text-body text-muted-foreground">
          {message}
        </p>
      ) : null}
    </form>
  )
}
