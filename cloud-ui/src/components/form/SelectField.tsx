import { MenuItem, TextField, Typography } from '@wso2/oxygen-ui';
import type { ReactNode } from 'react';

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectFieldProps {
  label: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  helperText?: ReactNode;
  required?: boolean;
  disabled?: boolean;
  error?: boolean;
}

/** A labelled dropdown with a placeholder, the label above it as on the other form fields. */
export function SelectField({
  label,
  value,
  options,
  onChange,
  placeholder,
  helperText,
  required,
  disabled,
  error,
}: SelectFieldProps) {
  return (
    <TextField
      select
      fullWidth
      labelPlacement="top"
      label={label}
      required={required}
      disabled={disabled}
      error={error}
      helperText={helperText}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      slotProps={{
        select: {
          displayEmpty: true,
          renderValue: (selected) =>
            selected ? (
              (options.find((o) => o.value === selected)?.label ?? String(selected))
            ) : (
              <Typography component="span" color="text.disabled">
                {placeholder}
              </Typography>
            ),
        },
      }}
    >
      {options.map((o) => (
        <MenuItem key={o.value} value={o.value}>
          {o.label}
        </MenuItem>
      ))}
    </TextField>
  );
}
