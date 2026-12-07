// Fixture for validation runs on Windows: stands in for the real agent CLIs (claude, codex) so that no test, doctor
// check or smoke run starts a real one, and nothing contacts a model provider or telemetry. Reports itself as not
// installed. Reached through the npm-style launcher shims next to it, which Bogen runs as `node offline-cli.js`.
process.stderr.write('stand-in: no agent CLI in validation runs\n');
process.exit(127);
