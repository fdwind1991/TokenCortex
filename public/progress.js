// Skip polling entirely on fast reads. Only file counts leave the local reader.
const status = document.querySelector('[data-pending]');
async function update() {
    if (status.hidden || status.parentElement.hidden) return;
    try {
        const response = await fetch('progress.json', {cache:'no-store', credentials:'omit', redirect:'error'});
        const {done, total} = await response.json();
        if (total) status.textContent = 'Reading local activity… ' + done + ' / ' + total + ' files';
    } catch { /* The usage request owns the error state. */ }
    setTimeout(update, 1000);
}
setTimeout(update, 1200);
