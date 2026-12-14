const form = document.querySelector('#login-form');
const message = document.querySelector('#message');
const submitButton = form.querySelector('button[type="submit"]');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  message.textContent = '';
  submitButton.disabled = true;

  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: form.elements.email.value,
        password: form.elements.password.value
      })
    });
    const result = await response.json();

    if (!response.ok) throw new Error(result.error || 'Sign in failed.');
    window.location.assign('/dashboard');
  } catch (error) {
    message.textContent = error.message || 'Could not sign in. Please try again.';
  } finally {
    submitButton.disabled = false;
  }
});
