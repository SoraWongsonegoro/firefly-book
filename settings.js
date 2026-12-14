// Import page. Only needed where opening a file dialog from the popup would close it (Firefox).
FF.applyCachedAppearance();

const feedback = (message) => { document.getElementById('feedback').textContent = message; };
const input = document.getElementById('import-db-input');

document.getElementById('import-db-btn').addEventListener('click', () => input.click());
document.getElementById('export-db-btn').addEventListener('click', async () => {
    await FF.exportDatabase();
    feedback('Export complete.');
});
input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    try {
        const added = await FF.importDatabase(await file.text());
        feedback(`Import complete — ${added} new quote${added === 1 ? '' : 's'} added.`);
    } catch (e) {
        feedback(`Import failed: ${e.message}`);
    }
});
FF.storage.get(Object.keys(FF.DEFAULTS)).then((s) => FF.applyAppearance({ ...FF.DEFAULTS, ...s }));
