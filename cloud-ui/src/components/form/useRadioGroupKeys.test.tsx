import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRadioGroupKeys } from './useRadioGroupKeys';

const SIZES = ['small', 'medium', 'large'] as const;

function Sizes() {
  const [size, setSize] = useState<(typeof SIZES)[number]>('medium');
  const radio = useRadioGroupKeys(SIZES, size, setSize);
  return (
    <div role="radiogroup" aria-label="Size">
      {SIZES.map((s, i) => (
        <button key={s} type="button" {...radio(i)} onClick={() => setSize(s)}>
          {s}
        </button>
      ))}
    </div>
  );
}

describe('useRadioGroupKeys', () => {
  it('makes the selected option the only Tab stop', () => {
    render(<Sizes />);
    expect(screen.getByRole('radio', { name: 'medium' })).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('radio', { name: 'small' })).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('radio', { name: 'large' })).toHaveAttribute('tabindex', '-1');
  });

  it('moves selection and focus with the arrow keys, wrapping at the ends', async () => {
    const user = userEvent.setup();
    render(<Sizes />);
    await user.tab();
    expect(screen.getByRole('radio', { name: 'medium' })).toHaveFocus();

    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'large' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'large' })).toHaveFocus();

    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'small' })).toBeChecked();

    await user.keyboard('{End}');
    expect(screen.getByRole('radio', { name: 'large' })).toBeChecked();
    await user.keyboard('{Home}');
    expect(screen.getByRole('radio', { name: 'small' })).toHaveFocus();
  });
});
