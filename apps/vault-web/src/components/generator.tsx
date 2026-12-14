import { useState } from "react"
import { MagicWand01Icon, RefreshIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@even/ui/components/button"
import { Popover, PopoverContent, PopoverTrigger } from "@even/ui/components/popover"
import { Switch } from "@even/ui/components/switch"
import { cn } from "@even/ui/lib/utils"
import { generatePassword, GENERATOR_DEFAULTS, type GeneratorOptions } from "@even/vault-core/generator"
import { useI18n } from "@/i18n"

const KINDS = ["lower", "upper", "digits", "symbols"] as const
const OPTIONS_KEY = "even.vault.generator"

/** The choices made last time; they say nothing about any password. */
function storedOptions(): GeneratorOptions {
  try {
    const stored = JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "null") as Partial<GeneratorOptions> | null
    const options = { ...GENERATOR_DEFAULTS, ...stored }
    if (KINDS.some((kind) => options[kind]) && options.length >= 8 && options.length <= 64) return options
  } catch {
    // The defaults.
  }
  return GENERATOR_DEFAULTS
}

/** A button that opens the generator; `onUse` gets the password that was chosen. */
export function GeneratorButton({ onUse }: { onUse: (password: string) => void }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [options, setOptions] = useState(storedOptions)
  const [password, setPassword] = useState("")

  const make = (next: GeneratorOptions) => {
    setOptions(next)
    setPassword(generatePassword(next))
    try {
      localStorage.setItem(OPTIONS_KEY, JSON.stringify(next))
    } catch {
      // Only for this time.
    }
  }

  const toggle = (kind: (typeof KINDS)[number]) => {
    const next = { ...options, [kind]: !options[kind] }
    // One kind always stays on.
    if (KINDS.some((other) => next[other])) make(next)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) make(options)
        else setPassword("")
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t.item.generate} title={t.item.generate}>
          <HugeiconsIcon icon={MagicWand01Icon} strokeWidth={2} aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="vault-generator">
        <div className="vault-generated" translate="no">
          <span>
            {[...password].map((char, index) => (
              <span key={index} className={cn(/[0-9]/.test(char) && "is-digit", /[^a-zA-Z0-9]/.test(char) && "is-symbol")}>
                {char}
              </span>
            ))}
          </span>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t.generator.again} title={t.generator.again} onClick={() => make(options)}>
            <HugeiconsIcon icon={RefreshIcon} strokeWidth={2} aria-hidden="true" />
          </Button>
        </div>
        <label className="vault-generator-length">
          <span>{t.generator.length}</span>
          <input
            type="range"
            min={8}
            max={64}
            value={options.length}
            onChange={(event) => make({ ...options, length: Number(event.target.value) })}
          />
          <output>{options.length}</output>
        </label>
        <div className="vault-generator-kinds">
          {KINDS.map((kind) => (
            <button key={kind} type="button" className={cn(options[kind] && "is-on")} aria-pressed={options[kind]} onClick={() => toggle(kind)}>
              {t.generator[kind]}
            </button>
          ))}
        </div>
        <label className="vault-generator-switch">
          <span>{t.generator.noLookalikes}</span>
          <Switch checked={options.noLookalikes} onCheckedChange={(checked) => make({ ...options, noLookalikes: checked })} />
        </label>
        <Button
          type="button"
          className="w-full"
          onClick={() => {
            onUse(password)
            setOpen(false)
            setPassword("")
          }}
        >
          {t.generator.use}
        </Button>
      </PopoverContent>
    </Popover>
  )
}
