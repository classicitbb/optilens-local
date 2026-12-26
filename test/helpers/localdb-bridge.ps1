# Test-only bridge: runs parameterised T-SQL against SQL Server LocalDB over stdin/stdout, one connection per process.
param([string]$Database = 'master')
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName System.Web.Extensions
$json = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$json.MaxJsonLength = 100000000
$connection = New-Object System.Data.SqlClient.SqlConnection "Data Source=(localdb)\MSSQLLocalDB;Initial Catalog=$Database;Integrated Security=True;Pooling=False;Connect Timeout=30"
$connection.Open()
$transaction = $null
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $message = $json.DeserializeObject($line)
  $reply = @{ id = $message.id }
  try {
    switch ($message.op) {
      'begin' { $transaction = $connection.BeginTransaction() }
      'commit' { $transaction.Commit(); $transaction = $null }
      'rollback' { if ($transaction -and $transaction.Connection) { $transaction.Rollback() }; $transaction = $null }
      'query' {
        $command = $connection.CreateCommand()
        $command.Transaction = $transaction
        $command.CommandText = $message.text
        foreach ($p in $message.params) {
          $parameter = $command.Parameters.Add([string]$p.name, [System.Data.SqlDbType]([string]$p.type))
          if ($p.size) { $parameter.Size = $p.size }
          if ($p.scale) { $parameter.Precision = 18; $parameter.Scale = $p.scale }
          if ($null -eq $p.value) { $parameter.Value = [DBNull]::Value }
          elseif ($p.type -eq 'UniqueIdentifier') { $parameter.Value = [Guid]$p.value }
          elseif ($p.type -eq 'Decimal') { $parameter.Value = [decimal]::Parse([string]$p.value, [Globalization.CultureInfo]::InvariantCulture) }
          elseif ($p.type -eq 'DateTime2') { $parameter.Value = [DateTime]::Parse([string]$p.value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal) }
          else { $parameter.Value = $p.value }
        }
        $sets = [System.Collections.ArrayList]::new()
        $reader = $command.ExecuteReader()
        try {
          do {
            if ($reader.FieldCount -gt 0) {
              $rows = [System.Collections.ArrayList]::new()
              while ($reader.Read()) {
                $row = @{}
                for ($i = 0; $i -lt $reader.FieldCount; $i++) {
                  $value = $reader.GetValue($i)
                  if ($null -ne $value) { $value = $value.PSObject.BaseObject }
                  if ($value -is [DBNull]) { $value = $null }
                  elseif ($value -is [Guid]) { $value = $value.ToString().ToUpper() }
                  elseif ($value -is [DateTime]) { $value = @{ '$date' = $value.ToString('yyyy-MM-ddTHH:mm:ss.fffZ') } }
                  $row[$reader.GetName($i)] = $value
                }
                [void]$rows.Add($row)
              }
              [void]$sets.Add($rows)
            }
          } while ($reader.NextResult())
        } finally { $reader.Close() }
        $reply.sets = $sets
      }
    }
  } catch {
    $e = $_.Exception
    while ($e -and -not ($e -is [System.Data.SqlClient.SqlException]) -and $e.InnerException) { $e = $e.InnerException }
    $reply.error = $e.Message
    if ($e -is [System.Data.SqlClient.SqlException]) { $reply.number = $e.Number }
  }
  [Console]::Out.WriteLine($json.Serialize($reply))
  [Console]::Out.Flush()
}
$connection.Close()
