import { TextField } from '@wso2/oxygen-ui';
import { useState } from 'react';

/**
 * A required whole-number field. It can be cleared and retyped: the value
 * changes only when the text parses as a number, and the field shows the
 * stored value again on blur. The browser's arrows stop at min and max;
 * typed values outside them are left to the form's validation.
 */
export function NumberField({
  label,
  helperText,
  error,
  min,
  max,
  value,
  onChange,
}: {
  label: string;
  helperText: string;
  error: boolean;
  min: number;
  max: number;
  value: number;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <TextField
      type="number"
      label={label}
      labelPlacement="top"
      required
      fullWidth
      value={text ?? String(value)}
      onChange={(e) => {
        setText(e.target.value);
        const n = parseInt(e.target.value, 10);
        if (!Number.isNaN(n)) onChange(n);
      }}
      onBlur={() => setText(null)}
      error={error}
      helperText={helperText}
      slotProps={{ htmlInput: { min, max } }}
    />
  );
}
