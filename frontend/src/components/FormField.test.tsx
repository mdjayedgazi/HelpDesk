import { ChakraProvider } from '@chakra-ui/react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useForm } from 'react-hook-form'
import { describe, expect, it, vi } from 'vite-plus/test'

import { SelectInput } from './FormField.tsx'
import { system } from '../theme/system.ts'

function renderWithChakra(ui: React.ReactElement) {
  return render(ui, {
    wrapper: ({ children }) => <ChakraProvider value={system}>{children}</ChakraProvider>,
  })
}

interface FormValues {
  category: string
}

/**
 * `react-hook-form` hands `ref`, `name`, `onChange` and `onBlur` to the field
 * component. They must land on the real `<select>`, not Chakra's wrapper
 * `<div>`, or the form value silently stays empty.
 */
function Harness({ onSubmit }: { onSubmit: (values: FormValues) => void }) {
  const form = useForm<FormValues>({ defaultValues: { category: '' } })
  return (
    <form onSubmit={form.handleSubmit(onSubmit)}>
      <SelectInput id='category' {...form.register('category')}>
        <option value=''>Choose one</option>
        <option value='ACCOUNT_ACCESS'>I can&apos;t sign in</option>
        <option value='BILLING'>Billing or payment</option>
      </SelectInput>
      <button type='submit'>Submit</button>
    </form>
  )
}

describe('SelectInput', () => {
  it('renders the id and name on the real select element', () => {
    renderWithChakra(<Harness onSubmit={vi.fn()} />)

    const select = screen.getByRole('combobox')
    expect(select.tagName).toBe('SELECT')
    expect(select).toHaveAttribute('id', 'category')
    expect(select).toHaveAttribute('name', 'category')
  })

  it('updates the react-hook-form value when an option is chosen', async () => {
    const onSubmit = vi.fn()
    renderWithChakra(<Harness onSubmit={onSubmit} />)

    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'ACCOUNT_ACCESS' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({ category: 'ACCOUNT_ACCESS' }, expect.anything())
    })
  })
})
