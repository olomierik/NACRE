/** A text field from a submitted form ('' when missing). */
export function formValue(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}
