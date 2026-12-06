import { Field, Input, NativeSelect, Stack, Textarea } from '@chakra-ui/react'
import { forwardRef, type ReactNode } from 'react'

import { palette } from '../theme/palette.ts'

export interface FormFieldProps {
  label: ReactNode
  htmlFor?: string
  error?: string
  helperText?: ReactNode
  required?: boolean
  children: ReactNode
}

export function FormField({
  label,
  htmlFor,
  error,
  helperText,
  required,
  children,
}: FormFieldProps) {
  return (
    <Field.Root invalid={Boolean(error)} required={required} gap='1.5'>
      <Field.Label htmlFor={htmlFor} fontSize='sm' fontWeight='medium' color={palette.text}>
        {label}
        {required ? <Field.RequiredIndicator color={palette.textMuted} /> : null}
      </Field.Label>
      {children}
      {error ? (
        <Field.ErrorText fontSize='xs' role='alert'>
          {error}
        </Field.ErrorText>
      ) : helperText ? (
        <Field.HelperText fontSize='xs' color={palette.textMuted}>
          {helperText}
        </Field.HelperText>
      ) : null}
    </Field.Root>
  )
}

const inputStyles = {
  bg: palette.surface,
  borderColor: palette.border,
  borderRadius: 'l2',
  fontSize: 'sm',
  _placeholder: { color: palette.textFaint },
  _hover: { borderColor: palette.borderStrong },
  _focus: { borderColor: palette.ink },
} as const

export const TextInput = forwardRef<HTMLInputElement, React.ComponentProps<typeof Input>>(
  function TextInput(props, ref) {
    return <Input ref={ref} {...inputStyles} {...props} />
  },
)

export const TextAreaInput = forwardRef<HTMLTextAreaElement, React.ComponentProps<typeof Textarea>>(
  function TextAreaInput(props, ref) {
    return <Textarea ref={ref} {...inputStyles} {...props} />
  },
)

/**
 * `NativeSelect.Root` is a wrapper `<div>`; only `NativeSelect.Field` is the
 * real `<select>`. `react-hook-form`'s `register()` returns `ref`, `name`,
 * `onChange` and `onBlur`, so they must reach the field, not the wrapper, or
 * the form never receives the chosen value. `disabled` stays on the root
 * because the wrapper owns the disabled styling.
 */
type SelectInputProps = Omit<
  React.ComponentProps<typeof NativeSelect.Root>,
  'onChange' | 'onBlur'
> &
  Pick<
    React.ComponentProps<typeof NativeSelect.Field>,
    'id' | 'name' | 'value' | 'defaultValue' | 'onChange' | 'onBlur'
  >

export const SelectInput = forwardRef<HTMLSelectElement, SelectInputProps>(function SelectInput(
  { children, id, name, value, defaultValue, onChange, onBlur, disabled, ...rest },
  ref,
) {
  return (
    <NativeSelect.Root size='sm' disabled={disabled} {...rest}>
      <NativeSelect.Field
        ref={ref}
        id={id}
        name={name}
        value={value}
        defaultValue={defaultValue}
        onChange={onChange}
        onBlur={onBlur}
        {...inputStyles}
      >
        {children}
      </NativeSelect.Field>
      <NativeSelect.Indicator color={palette.textMuted} />
    </NativeSelect.Root>
  )
})

export function FormStack({ children }: { children: ReactNode }) {
  return <Stack gap='5'>{children}</Stack>
}
