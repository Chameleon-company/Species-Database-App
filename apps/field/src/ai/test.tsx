import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import {
  classifyImage,
  type InferenceBackend,
  type SpeciesPrediction,
} from "./species-classifier.ts";

type EvaluationRow = {
  fileName: string;
  expected: string;
  server: string;
  serverConfidence: number;
  serverUncertain: boolean;
};

type BackendResults = Record<InferenceBackend, Record<string, SpeciesPrediction>>;

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  let insideQuotes = false;

  for (let index = 0; index < line.length; index++) {
    const character = line[index];

    if (character === '"') {
      if (insideQuotes && line[index + 1] === '"') {
        field += '"';
        index++;
      } else {
        insideQuotes = !insideQuotes;
      }
    } else if (character === "," && !insideQuotes) {
      fields.push(field);
      field = "";
    } else {
      field += character;
    }
  }

  fields.push(field);
  return fields;
}

function parseEvaluationCsv(contents: string): EvaluationRow[] {
  const lines = contents.trim().split(/\r?\n/);

  if (lines.length < 2) {
    throw new Error("The evaluation CSV contains no image records.");
  }

  const headers = parseCsvLine(lines[0]);

  const requiredColumns = [
    "file_name",
    "expected_label",
    "predicted_label",
    "confidence",
    "uncertain",
  ];

  const columnIndices = requiredColumns.map((column) => headers.indexOf(column));

  if (columnIndices.some((index) => index < 0)) {
    throw new Error("The evaluation CSV is missing one or more required columns.");
  }

  const [fileIndex, expectedIndex, predictedIndex, confidenceIndex, uncertainIndex] = columnIndices;

  return lines
    .slice(1)
    .filter((line) => line.trim())
    .map((line) => {
      const fields = parseCsvLine(line);
      const confidence = Number(fields[confidenceIndex]);

      if (
        !fields[fileIndex] ||
        !fields[expectedIndex] ||
        !fields[predictedIndex] ||
        !Number.isFinite(confidence)
      ) {
        throw new Error(`Invalid evaluation CSV record: ${line}`);
      }

      return {
        fileName: fields[fileIndex],
        expected: fields[expectedIndex],
        server: fields[predictedIndex],
        serverConfidence: confidence,
        serverUncertain: fields[uncertainIndex].toLowerCase() === "true",
      };
    });
}

export function TestApp() {
  const [evaluationRows, setEvaluationRows] = useState<EvaluationRow[]>([]);
  const [backend, setBackend] = useState<InferenceBackend>("wasm");
  const [results, setResults] = useState<BackendResults>({
    wasm: {},
    webgpu: {},
  });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [dataLoading, setDataLoading] = useState(true);
  const [progress, setProgress] = useState("");

  useEffect(() => {
    let cancelled = false;

    async function loadEvaluationData() {
      try {
        const response = await fetch("/__evaluation_results.csv");

        if (!response.ok) {
          throw new Error(`Could not load evaluation CSV: HTTP ${response.status}.`);
        }

        const contents = await response.text();
        const rows = parseEvaluationCsv(contents);

        if (rows.length !== 12) {
          throw new Error(`Expected 12 evaluation images, but found ${rows.length}.`);
        }

        if (!cancelled) {
          setEvaluationRows(rows);
          setProgress("Loaded all 12 evaluation records.");
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not load evaluation data.");
        }
      } finally {
        if (!cancelled) {
          setDataLoading(false);
        }
      }
    }

    void loadEvaluationData();

    return () => {
      cancelled = true;
    };
  }, []);

  async function handleClassify() {
    if (evaluationRows.length !== 12 || loading) {
      return;
    }

    setLoading(true);
    setError(null);
    setProgress("");

    setResults((previous) => ({
      ...previous,
      [backend]: {},
    }));

    const failures: string[] = [];
    let completed = 0;

    for (const row of evaluationRows) {
      setProgress(`Loading and classifying ${completed + 1} of 12: ${row.fileName}`);

      try {
        const imageUrl = `/__evaluation/${encodeURIComponent(row.expected)}/${encodeURIComponent(row.fileName)}`;
        const response = await fetch(imageUrl);

        if (!response.ok) {
          throw new Error(`Could not load image: HTTP ${response.status}.`);
        }

        const blob = await response.blob();
        const file = new File([blob], row.fileName, {
          type: blob.type || "image/webp",
        });

        const prediction = await classifyImage(file, backend);

        setResults((previous) => ({
          ...previous,
          [backend]: {
            ...previous[backend],
            [row.fileName]: prediction,
          },
        }));

        completed++;
      } catch (err) {
        failures.push(`${row.fileName}: ${err instanceof Error ? err.message : "Unknown error"}`);
      }
    }

    setProgress(`Finished: ${completed} of 12 images classified.`);

    if (failures.length > 0) {
      setError(failures.join("\n"));
    }

    setLoading(false);
  }

  const backendResults = results[backend];
  const completedCount = Object.keys(backendResults).length;

  const serverMatches = evaluationRows.filter((row) => {
    const prediction = backendResults[row.fileName];
    return prediction && prediction.species === row.server;
  }).length;

  const rows = evaluationRows.map((row) => ({
    ...row,
    prediction: backendResults[row.fileName],
  }));

  return (
    <main
      style={{
        maxWidth: "1400px",
        margin: "30px auto",
        padding: "20px",
        fontFamily: "Arial, sans-serif",
      }}
    >
      <h1>LiteRT Species Classifier</h1>

      <p>
        Compare browser-based WASM and WebGPU predictions against the Flask server baseline using 12
        production evaluation images.
      </p>

      <section style={{ marginTop: "24px" }}>
        <h3>1. Evaluation dataset</h3>

        {dataLoading ? (
          <p>Loading evaluation records...</p>
        ) : evaluationRows.length === 12 ? (
          <p style={{ color: "green" }}>
            Loaded all 12 evaluation records from the Flask evaluation CSV.
          </p>
        ) : (
          <p style={{ color: "#b45309" }}>Evaluation records could not be loaded.</p>
        )}
      </section>

      <section style={{ marginTop: "24px" }}>
        <h3>2. Select the inference backend</h3>

        <select
          value={backend}
          disabled={loading}
          onChange={(event) => {
            setBackend(event.currentTarget.value as InferenceBackend);
            setError(null);
          }}
        >
          <option value="wasm">WASM</option>
          <option value="webgpu">WebGPU</option>
        </select>

        <br />

        <button
          type="button"
          disabled={evaluationRows.length !== 12 || loading || dataLoading}
          onClick={handleClassify}
          style={{
            marginTop: "16px",
            padding: "10px 18px",
            cursor: "pointer",
          }}
        >
          {loading ? "Classifying..." : `Run all 12 using ${backend.toUpperCase()}`}
        </button>
      </section>

      {progress && <p style={{ marginTop: "20px" }}>{progress}</p>}

      {error && (
        <pre
          role="alert"
          style={{
            color: "red",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
          {error}
        </pre>
      )}

      {completedCount > 0 && (
        <section style={{ marginTop: "30px" }}>
          <h2>{backend.toUpperCase()} Results</h2>

          <p>Completed: {completedCount} / 12</p>

          <p>
            Matches with Flask server: {serverMatches} / {completedCount}
          </p>

          <div style={{ overflowX: "auto" }}>
            <table
              style={{
                width: "100%",
                borderCollapse: "collapse",
                fontSize: "13px",
                textAlign: "left",
              }}
            >
              <thead>
                <tr>
                  {[
                    "Image",
                    "Expected species",
                    "Flask prediction",
                    "Flask confidence",
                    "Flask uncertain",
                    "Browser prediction",
                    "Browser confidence",
                    "Browser uncertain",
                    "Inference time (ms)",
                    "Server match",
                  ].map((heading) => (
                    <th
                      key={heading}
                      style={{
                        padding: "10px",
                        borderBottom: "2px solid #999",
                      }}
                    >
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>

              <tbody>
                {rows.map((row) => (
                  <tr key={row.fileName}>
                    <td style={{ padding: "10px", borderBottom: "1px solid #ddd" }}>
                      {row.fileName}
                    </td>

                    <td style={{ padding: "10px", borderBottom: "1px solid #ddd" }}>
                      {row.expected}
                    </td>

                    <td style={{ padding: "10px", borderBottom: "1px solid #ddd" }}>
                      {row.server}
                    </td>

                    <td style={{ padding: "10px", borderBottom: "1px solid #ddd" }}>
                      {(row.serverConfidence * 100).toFixed(2)}%
                    </td>

                    <td style={{ padding: "10px", borderBottom: "1px solid #ddd" }}>
                      {row.serverUncertain ? "Yes" : "No"}
                    </td>

                    <td style={{ padding: "10px", borderBottom: "1px solid #ddd" }}>
                      {row.prediction?.species ?? "Pending"}
                    </td>

                    <td style={{ padding: "10px", borderBottom: "1px solid #ddd" }}>
                      {row.prediction ? `${(row.prediction.confidence * 100).toFixed(2)}%` : "-"}
                    </td>

                    <td style={{ padding: "10px", borderBottom: "1px solid #ddd" }}>
                      {row.prediction ? (row.prediction.uncertain ? "Yes" : "No") : "-"}
                    </td>

                    <td style={{ padding: "10px", borderBottom: "1px solid #ddd" }}>
                      {row.prediction ? row.prediction.inferenceTimeMs.toFixed(2) : "-"}
                    </td>

                    <td style={{ padding: "10px", borderBottom: "1px solid #ddd" }}>
                      {!row.prediction ? "-" : row.prediction.species === row.server ? "Yes" : "No"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </main>
  );
}

render(<TestApp />, document.getElementById("app")!);
