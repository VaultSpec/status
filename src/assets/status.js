// Small extras on top of a page that works without JavaScript:
// times in the reader's own time zone, a refresh every minute, and accessible errors on the alerts form.

(() => {
  const times = document.querySelectorAll('time[data-local]');
  if (times.length) {
    const dt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const t = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
    times.forEach((el) => {
      const d = new Date(el.getAttribute('datetime'));
      if (!Number.isNaN(d.valueOf())) el.textContent = (el.dataset.local === 'time' ? t : dt).format(d);
    });
    const note = document.querySelector('[data-tz-note]');
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (note && zone) note.textContent = `Times are in your time zone (${zone}).`;
  }

  // Refresh the status while the tab is visible, unless someone is filling in the form
  const every = Number(document.body.dataset.refresh || 0);
  if (every) {
    let touched = false;
    document.addEventListener('input', () => { touched = true; });
    setInterval(() => {
      if (!touched && document.visibilityState === 'visible' && !document.activeElement?.closest('form')) location.reload();
    }, every * 1000);
  }

  // Keep aria-invalid and aria-describedby in step with :user-invalid, and focus the field after a failed submit
  const form = document.querySelector('.alerts-form');
  if (!form) return;
  const email = form.querySelector('input[type="email"]');
  const errorId = email.dataset.error;
  const sync = () => {
    const invalid = email.matches(':user-invalid') || (email.getAttribute('aria-invalid') === 'true' && !email.checkValidity());
    email.setAttribute('aria-invalid', invalid ? 'true' : 'false');
    if (invalid) email.setAttribute('aria-describedby', errorId);
    else email.removeAttribute('aria-describedby');
  };
  if (email.getAttribute('aria-invalid') !== 'true') email.setAttribute('aria-invalid', 'false');
  email.addEventListener('blur', sync);
  email.addEventListener('input', () => { if (email.getAttribute('aria-invalid') === 'true') sync(); });
  form.addEventListener('submit', (e) => {
    if (!email.checkValidity()) {
      e.preventDefault();
      email.setAttribute('aria-invalid', 'true');
      email.setAttribute('aria-describedby', errorId);
      email.focus();
    }
  });
})();
