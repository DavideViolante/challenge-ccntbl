const eur = new Intl.NumberFormat('en-BE', { style: 'currency', currency: 'EUR' });

export const formatCents = (cents: number) => eur.format(cents / 100);

export const formatDate = (iso: string | undefined) =>
  iso
    ? new Intl.DateTimeFormat('en-GB', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Europe/Brussels',
      }).format(new Date(iso))
    : '—';
