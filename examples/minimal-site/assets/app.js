// Reads a JSON file from the same site to show that fetch() works on Dash Platform.
fetch('assets/data.json')
  .then((response) => response.json())
  .then((data) => { document.getElementById('from-json').textContent = `data.json says: ${data.message} (version ${data.version})`; })
  .catch((error) => { document.getElementById('from-json').textContent = `Could not read data.json: ${error.message}`; });
