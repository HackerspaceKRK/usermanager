import { useState, useEffect } from "react"
import { useParams, useNavigate, Link } from "react-router-dom"
import { format, addDays, formatDistanceToNow } from "date-fns"
import { fromZonedTime, toZonedTime } from "date-fns-tz"
import {
  ArrowLeftIcon,
  PlusIcon,
  XIcon,
  SaveIcon,
  Loader2Icon,
} from "lucide-react"
import { useAuth } from "@/auth/AuthContext"
import { getUser, updateUser, createUser, setUserPassword, listGroups, listAttr } from "@/api/authentik"
import type { User, Group, UserAttributes } from "@/api/authentik"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { PageLayout } from "@/components/PageLayout"
import { WebNFCScanButton } from "@/components/ScanButton"
import { ProxmarkScanButton } from "@/components/ProxmarkScanButton"
import { MatrixAccountBadge } from "@/components/IntegrationBadges"
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxValue,
  useComboboxAnchor,
} from "@/components/ui/combobox"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

const TZ = "Europe/Warsaw"

// Basic Matrix ID shape (@localpart:server); the bot does the strict normalization.
const MXID_RE = /^@[^\s:@]+:[^\s:@]+$/

/**
 * Matrix user names are case-sensitive (@Jan:x and @jan:x are different accounts), so only the server part (a DNS
 * name) is lowercased; the user name stays exactly as typed. Matches the bot's normalization.
 */
function normalizeMxid(handle: string): string {
  const h = handle.trim()
  const i = h.indexOf(":")
  return i < 0 ? h : h.slice(0, i) + ":" + h.slice(i + 1).toLowerCase()
}

/**
 * Authentik replaces the WHOLE `attributes` object on PATCH. Start from the attributes loaded with the user and
 * overwrite only the keys this form manages (`undefined` removes a key); otherwise every other attribute
 * (matrixHandles, bot statuses, Authentik's own settings, ...) is silently wiped on save.
 */
function mergeAttributes(base: UserAttributes, managed: Record<string, unknown>): UserAttributes {
  const next: UserAttributes = { ...base }
  for (const [key, value] of Object.entries(managed)) {
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  return next
}

function tsToDateStr(ts: number): string {
  return format(toZonedTime(new Date(ts * 1000), TZ), "yyyy-MM-dd")
}

function dateStrToTs(s: string): number {
  return Math.floor(fromZonedTime(`${s}T23:59:00`, TZ).getTime() / 1000)
}

function extendDate(currentDateStr: string, days: number): string {
  const now = new Date()
  const current = currentDateStr ? new Date(currentDateStr + "T00:00:00") : null
  const base = current && current > now ? current : now
  return format(addDays(base, days), "yyyy-MM-dd")
}

// ── Small reusable list row ───────────────────────────────────────────────────

function ListRow({
  children,
  onRemove,
}: {
  children: React.ReactNode
  onRemove: () => void
}) {
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1">{children}</div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={onRemove}
        className="shrink-0 text-muted-foreground hover:text-destructive"
      >
        <XIcon className="size-4" />
      </Button>
    </div>
  )
}

// ── Field wrapper ─────────────────────────────────────────────────────────────

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string
  htmlFor?: string
  children: React.ReactNode
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────

export function EditUserPage() {
  const { id } = useParams<{ id: string }>()
  const isNew = id === "new"
  const pk = isNew ? null : parseInt(id ?? "", 10)

  const { token, loading: authLoading } = useAuth()
  const navigate = useNavigate()
  const chipsAnchor = useComboboxAnchor()

  // Form state
  const [username, setUsername] = useState("")
  const [email, setEmail] = useState("")
  const [displayName, setDisplayName] = useState("")
  const [bankAccounts, setBankAccounts] = useState<string[]>([])
  const [membershipDate, setMembershipDate] = useState("") // "yyyy-MM-dd" or ""
  const [telegramIds, setTelegramIds] = useState<string[]>([])
  const [mifareIds, setMifareIds] = useState<string[]>([])
  const [selectedGroups, setSelectedGroups] = useState<string[]>([]) // group UUIDs
  const [allGroups, setAllGroups] = useState<Group[]>([])
  const [foundUsBy, setFoundUsBy] = useState("")
  const [joinedDate, setJoinedDate] = useState("")
  const [matrixHandles, setMatrixHandles] = useState<string[]>([])
  // telegramIDs is shared with other tools (and written by the im-inviter bot): keep the stored format. A value that
  // was stored as text ("1, 2") is saved back as text; a list stays a list.
  const [telegramIdsAsText, setTelegramIdsAsText] = useState(false)
  const [baseAttributes, setBaseAttributes] = useState<UserAttributes>({}) // as loaded; see mergeAttributes

  const [password, setPassword] = useState("")
  const [errors, setErrors] = useState<Record<string, string>>({})

  const [loadingUser, setLoadingUser] = useState(!isNew)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  // Load all groups once
  useEffect(() => {
    if (!token) return
    listGroups(token).then(setAllGroups).catch(console.error)
  }, [token])

  // Load existing user
  useEffect(() => {
    if (isNew || !token || pk === null || isNaN(pk)) {
      setLoadingUser(false)
      return
    }
    setLoadingUser(true)
    getUser(token, pk)
      .then((u: User) => {
        setUsername(u.username)
        setEmail(u.email ?? "")
        setDisplayName(u.name ?? "")
        const raw = u.attributes.bankAccountNumber
        setBankAccounts(Array.isArray(raw) ? raw : raw ? [raw] : [])
        if (u.attributes.membershipExpirationTimestamp) {
          setMembershipDate(tsToDateStr(u.attributes.membershipExpirationTimestamp))
        }
        setTelegramIds(listAttr(u.attributes.telegramIDs)) // may be stored as an array or as "1, 2"
        setTelegramIdsAsText(typeof u.attributes.telegramIDs === "string")
        setMifareIds(u.attributes.mifareCardId ?? [])
        setSelectedGroups(u.groups ?? [])
        setFoundUsBy(u.attributes.foundUsBy ?? "")
        setJoinedDate(u.date_joined)
        setMatrixHandles(listAttr(u.attributes.matrixHandles))
        setBaseAttributes(u.attributes ?? {})
        setLoadingUser(false)
      })
      .catch((err: unknown) => {
        setSaveError(err instanceof Error ? err.message : String(err))
        setLoadingUser(false)
      })
  }, [token, pk, isNew])

  function validate(): Record<string, string> {
    const e: Record<string, string> = {}
    if (!username.trim())
      e.username = "Username is required"
    else if (username.length > 150)
      e.username = "Username must be 150 characters or fewer"
    if (!displayName.trim())
      e.name = "Name is required"
    if (!email.trim())
      e.email = "Email is required"
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      e.email = "Enter a valid email address"
    const badHandle = matrixHandles.map((h) => h.trim()).find((h) => h !== "" && !MXID_RE.test(h))
    if (badHandle) e.matrix = `Invalid Matrix account: ${badHandle} (expected @user:server)`
    return e
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    if (!token) return

    const validationErrors = validate()
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors)
      return
    }

    setSaving(true)
    setSaveError(null)

    const cleanedHandles = [...new Set(matrixHandles.map(normalizeMxid).filter(Boolean))]
    const attributes = mergeAttributes(baseAttributes, {
      bankAccountNumber: bankAccounts.filter(Boolean),
      membershipExpirationTimestamp: membershipDate
        ? dateStrToTs(membershipDate)
        : undefined,
      telegramIDs: telegramIdsAsText ? telegramIds.filter(Boolean).join(", ") : telegramIds.filter(Boolean),
      mifareCardId: mifareIds.filter(Boolean),
      foundUsBy: foundUsBy ? foundUsBy : undefined,
      matrixHandles: cleanedHandles.length > 0 ? cleanedHandles : undefined,
    })

    try {
      if (isNew) {
        const created = await createUser(token, {
          username,
          email: email || undefined,
          name: displayName || undefined,
          attributes,
          groups: selectedGroups,
        })
        if (password) await setUserPassword(token, created.pk, password)
      } else if (pk !== null) {
        await updateUser(token, pk, {
          username,
          email: email || undefined,
          name: displayName || undefined,
          attributes,
          groups: selectedGroups,
        })
        if (password) await setUserPassword(token, pk, password)
      }
      navigate("/users")
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err))
      setSaving(false)
    }
  }

  if (authLoading || loadingUser) {
    return (
      <PageLayout>
        <div className="flex items-center justify-center h-64 text-muted-foreground">
          <Loader2Icon className="size-6 animate-spin" />
        </div>
      </PageLayout>
    )
  }

  return (
    <PageLayout>
      <div className="max-w-2xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon-sm" asChild>
            <Link to="/users">
              <ArrowLeftIcon className="size-4" />
            </Link>
          </Button>
          <h1 className="text-2xl font-bold">
            {isNew ? "Create User" : `Edit User`}
          </h1>
        </div>

        <form onSubmit={(e) => { void handleSave(e) }} className="space-y-6">
          {/* Core fields */}
          <div className="space-y-4">
            <Field label="Username" htmlFor="username">
              <Input
                id="username"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value)
                  setErrors((prev) => ({ ...prev, username: "" }))
                }}
                autoComplete="off"
              />
              {errors.username && (
                <p className="text-xs text-destructive">{errors.username}</p>
              )}
            </Field>

            <Field label="Joined on" htmlFor="joined_date">
              <Input
                id="joined_date"
                value={joinedDate}
                disabled={true}
                />
              {new Date(joinedDate) < new Date("2023-08-01") && (
                <p className="text-xs text-accent">Joined date might be unreliable, user might've joined before we started using Authentik.</p>
              )}
            </Field>

            <Field label="Email" htmlFor="email">
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  setErrors((prev) => ({ ...prev, email: "" }))
                }}
              />
              {errors.email && (
                <p className="text-xs text-destructive">{errors.email}</p>
              )}
            </Field>

            <Field label="First name and Last name" htmlFor="displayName">
              <Input
                id="displayName"
                value={displayName}
                onChange={(e) => {
                  setDisplayName(e.target.value)
                  setErrors((prev) => ({ ...prev, name: "" }))
                }}
              />
              {errors.name && (
                <p className="text-xs text-destructive">{errors.name}</p>
              )}
            </Field>

            <Field label="Password" htmlFor="password">
              <Input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                placeholder={isNew ? "Optional" : "Leave blank to keep current password"}
              />
            </Field>


            <Field label="Groups">
              <Combobox
                items={allGroups.map((g) => g.pk)}
                filter={(groupPk, query) => {
                  const name = allGroups.find((g) => g.pk === groupPk)?.name ?? ""
                  return name.toLowerCase().includes(query.toLowerCase())
                }}
                multiple
                value={selectedGroups}
                onValueChange={setSelectedGroups}
              >
                <ComboboxChips ref={chipsAnchor}>
                  <ComboboxValue>
                    {selectedGroups.map((groupPk) => (
                      <ComboboxChip key={groupPk}>
                        {allGroups.find((g) => g.pk === groupPk)?.name ?? groupPk}
                      </ComboboxChip>
                    ))}
                  </ComboboxValue>
                  <ComboboxChipsInput placeholder="Add group…" />
                </ComboboxChips>
                <ComboboxContent anchor={chipsAnchor}>
                  <ComboboxEmpty>No groups found.</ComboboxEmpty>
                  <ComboboxList>
                    {(groupPk) => (
                      <ComboboxItem key={groupPk} value={groupPk}>
                        {allGroups.find((g) => g.pk === groupPk)?.name ?? groupPk}
                      </ComboboxItem>
                    )}
                  </ComboboxList>
                </ComboboxContent>
              </Combobox>
            </Field>
          </div>

          {/* Membership expiration */}
          <div className="space-y-1.5">
            <Label htmlFor="membershipDate">Membership expiration</Label>
            <div className="flex items-center gap-2 flex-wrap">
              <Input
                id="membershipDate"
                type="date"
                value={membershipDate}
                onChange={(e) => setMembershipDate(e.target.value)}
                className="w-44"
              />
              {(() => {
                const baseIsToday =
                  !membershipDate ||
                  new Date(membershipDate + "T00:00:00") <= new Date()
                return (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setMembershipDate(extendDate(membershipDate, 1))}
                    >
                      {baseIsToday ? "+1 day from today" : "+1 day"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setMembershipDate(extendDate(membershipDate, 7))}
                    >
                      {baseIsToday ? "+7 days from today" : "+7 days"}
                    </Button>
                  </>
                )
              })()}
              {membershipDate && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground"
                  onClick={() => setMembershipDate("")}
                >
                  Clear
                </Button>
              )}
            </div>
            {membershipDate && (
              <p className="text-xs text-muted-foreground">
                {(() => {
                  const expiry = fromZonedTime(`${membershipDate}T23:59:00`, TZ)
                  const relative = formatDistanceToNow(expiry, { addSuffix: true })
                  const label = expiry < new Date() ? `Expired ${relative}` : `Expires ${relative}`
                  return `${label} · ${format(toZonedTime(expiry, TZ), "yyyy-MM-dd HH:mm")} Europe/Warsaw`
                })()}
              </p>
            )}
          </div>

          {/* Bank account numbers */}
          <div className="space-y-2">
            <Label>Bank account numbers</Label>
            <div className="space-y-2">
              {bankAccounts.map((v, i) => (
                <ListRow key={i} onRemove={() => setBankAccounts((prev) => prev.filter((_, j) => j !== i))}>
                  <div className="flex flex-col gap-1">
                    <Input
                      value={v}
                      onChange={(e) =>
                        setBankAccounts((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))
                      }
                    />
                    {v && !/^\d{2} \d{4} \d{4} \d{4} \d{4} \d{4} \d{4}$/.test(v) && (
                      <p className="text-xs text-amber-600 dark:text-amber-400">
                        Invalid format — expected: DD DDDD DDDD DDDD DDDD DDDD DDDD
                      </p>
                    )}
                  </div>
                </ListRow>
              ))}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setBankAccounts((prev) => [...prev, ""])}
            >
              <PlusIcon className="size-4" />
              Add bank account
            </Button>
          </div>

          {/* Matrix accounts */}
          <div className="space-y-2">
            <Label>Matrix accounts</Label>
            <div className="space-y-2">
              {matrixHandles.map((v, i) => (
                <ListRow key={i} onRemove={() => setMatrixHandles((prev) => prev.filter((_, j) => j !== i))}>
                  <div className="flex items-center gap-2">
                    <Input
                      value={v}
                      className="font-mono"
                      placeholder="@user:matrix.example.org"
                      onChange={(e) => {
                        setMatrixHandles((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))
                        setErrors((prev) => ({ ...prev, matrix: "" }))
                      }}
                    />
                    {!isNew && v.trim() && (
                      <MatrixAccountBadge account={baseAttributes.matrixAccounts?.[normalizeMxid(v)]} />
                    )}
                  </div>
                </ListRow>
              ))}
            </div>
            {errors.matrix && <p className="text-xs text-destructive">{errors.matrix}</p>}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setMatrixHandles((prev) => [...prev, ""])}
            >
              <PlusIcon className="size-4" />
              Add Matrix account
            </Button>
            {baseAttributes.matrixStatus && baseAttributes.matrixStatus !== "ok" && (
              <p className="text-xs text-amber-600 dark:text-amber-400">Bot: {baseAttributes.matrixStatus}</p>
            )}
            <p className="text-xs text-muted-foreground">
              The bot invites new accounts to the configured rooms automatically. Removing an account here does not
              remove it from any room. Manual invites: see the Invitations page.
            </p>
          </div>

          {/* Telegram IDs */}
          <div className="space-y-2">
            <Label>Telegram IDs</Label>
            <div className="space-y-2">
              {telegramIds.map((v, i) => (
                <ListRow key={i} onRemove={() => setTelegramIds((prev) => prev.filter((_, j) => j !== i))}>
                  <Input
                    type="number"
                    value={v}
                    placeholder="e.g. 123456789"
                    onChange={(e) =>
                      setTelegramIds((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))
                    }
                  />
                </ListRow>
              ))}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setTelegramIds((prev) => [...prev, ""])}
            >
              <PlusIcon className="size-4" />
              Add Telegram ID
            </Button>
            {telegramIds.some((tgId) => baseAttributes.telegramAccounts?.[tgId]) && (
              <div className="text-xs text-muted-foreground space-y-0.5">
                <div>Seen by the bot:</div>
                {telegramIds
                  .filter((tgId) => baseAttributes.telegramAccounts?.[tgId])
                  .map((tgId) => {
                    const info = baseAttributes.telegramAccounts![tgId]!
                    return (
                      <div key={tgId}>
                        <span className="font-mono">{tgId}</span> {info.username ? `@${info.username}` : "(no @username)"}
                        {info.name ? ` · ${info.name}` : ""}
                      </div>
                    )
                  })}
              </div>
            )}
            {baseAttributes.telegramUsername && (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                Waiting for {baseAttributes.telegramUsername} to send /start to the bot (requested by the user in their
                Authentik settings).
              </p>
            )}
            {baseAttributes.telegramStatus && baseAttributes.telegramStatus !== "ok" && (
              <p className="text-xs text-destructive">Bot: {baseAttributes.telegramStatus}</p>
            )}
            <p className="text-xs text-muted-foreground">
              Several accounts per user are fine. The bot adds accounts a user verifies via /start; it never removes
              entries.
            </p>
          </div>

          {/* Mifare Card IDs */}
          <div className="space-y-2">
            <Label>Mifare Card IDs</Label>
            <div className="space-y-2">
              {mifareIds.map((v, i) => (
                <ListRow key={i} onRemove={() => setMifareIds((prev) => prev.filter((_, j) => j !== i))}>
                  <Input
                    value={v}
                    className="font-mono"
                    onChange={(e) =>
                      setMifareIds((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))
                    }
                  />
                </ListRow>
              ))}
            </div>
            <div className="flex items-center gap-2 justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setMifareIds((prev) => [...prev, ""])}
              >
                <PlusIcon className="size-4" />
                Add manually
              </Button>
              <WebNFCScanButton onScan={(cardId) => setMifareIds((prev) => prev.includes(cardId) ? prev : [...prev, cardId])} />
              <ProxmarkScanButton onScan={(cardId) => setMifareIds((prev) => prev.includes(cardId) ? prev : [...prev, cardId])} />
            </div>
          </div>

          <div className="space-y-2">
            <Field label="Found us by">
              <Select value={foundUsBy} onValueChange={(value) => setFoundUsBy(value === "other" ? "" : value)}>
                <SelectTrigger>
                  <SelectValue placeholder="Select value..." />
                </SelectTrigger>
                <SelectContent align="end">
                  <SelectItem value="other">Other</SelectItem>
                  <SelectItem value="meetup">Meetup</SelectItem>
                  <SelectItem value="ai">AI</SelectItem>
                  <SelectItem value="facebook">Facebook</SelectItem>
                  <SelectItem value="friend">Friend</SelectItem>
                  <SelectItem value="polandrock">Pol'and'Rock</SelectItem>
                  <SelectItem value="burzenin">Burzenin</SelectItem>
                  <SelectItem value="govermnent">City/govt brochure etc</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>

          {saveError && (
            <div className="rounded-md bg-destructive/10 text-destructive px-4 py-2 text-sm border border-destructive/20">
              {saveError}
            </div>
          )}

          {/* Actions */}
          <div className="flex items-center gap-3 pt-2">
            <Button type="submit" disabled={saving}>
              {saving ? (
                <Loader2Icon className="size-4 animate-spin" />
              ) : (
                <SaveIcon className="size-4" />
              )}
              {isNew ? "Create User" : "Save Changes"}
            </Button>
            <Button type="button" variant="outline" onClick={() => navigate("/users")}>
              Cancel
            </Button>
          </div>
        </form>
      </div>
    </PageLayout>
  )
}
