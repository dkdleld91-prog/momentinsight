if (new URLSearchParams(location.search).get('q')?.trim()) {
  document.documentElement.setAttribute('data-mo-query', '');
  document.addEventListener('DOMContentLoaded', () => document.documentElement.removeAttribute('data-mo-query'));
}
