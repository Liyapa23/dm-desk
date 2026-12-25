const form = document.getElementById('login');
const said = document.getElementById('said');
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  said.textContent = '';
  try {
    const answer = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-dmdesk': '1' }, body: JSON.stringify({ key: form.key.value }) });
    if (answer.ok) return location.replace('/');
    said.textContent = (await answer.json()).error;
    form.key.select();
  } catch {
    said.textContent = 'DM Desk did not answer. Check that the Mac is on and connected.';
  }
  button.disabled = false;
});
