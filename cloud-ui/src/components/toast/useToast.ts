import { useContext } from 'react';
import { ToastContext, type ToastApi } from './ToastContext';

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error('useToast must be called inside <ToastProvider>');
  return api;
}
