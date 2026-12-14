$ErrorActionPreference = 'Stop'

$checks = @('check-db', 'test-phase5', 'test-phase6', 'test-phase7-camera', 'test-phase8', 'test-phase9', 'test-phase10')
foreach ($check in $checks) {
    Write-Host "Running $check"
    npm run $check
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$files = @(
    'server.js', 'lib/audit.js', 'lib/backups.js', 'lib/notifications.js',
    'routes/admin.js', 'routes/academic.js', 'routes/phase5.js', 'routes/attendance.js',
    'routes/notifications.js', 'routes/reports.js', 'public/dashboard.js', 'public/camera-controller.js'
)
foreach ($file in $files) {
    Write-Host "Checking syntax: $file"
    node --check $file
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Write-Host 'Phase 11 automated checks completed. These checks do not cover physical webcams or a production host.'
