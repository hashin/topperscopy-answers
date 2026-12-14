// The per-page instruction. Bounding boxes use Gemini's native convention, [ymin, xmin, ymax, xmax] on a 0–1000 grid:
// it is what the models were trained to emit, so it is the most accurate thing to ask for.
export function answerPrompt({ paper, questionsHere, prevQuestion }) {
  const qs = questionsHere.length
    ? questionsHere.map((q, k) => `  ${k + 1}. ${q.text.slice(0, 300)}`).join('\n')
    : '  (none — this page should only continue an earlier answer, or be a cover/instructions page)';
  return `This image is ONE page of a UPSC Civil Services Mains answer booklet (${paper}). The printed or typed text is the exam question; the HANDWRITING is the candidate's answer. Transcribe the candidate's handwritten answer.

Questions that start on this page, from an earlier reading of the printed text:
${qs}
${prevQuestion ? `The answer to this question may continue at the top of the page: ${prevQuestion.slice(0, 200)}` : ''}

Rules:
- Transcribe VERBATIM: the candidate's own words, spelling and abbreviations. Do not correct, complete, summarise or improve anything.
- A word you cannot read: write [illegible]. A guess you are unsure of: write it as [?word]. Never invent text.
- Ignore the printed question itself, page headers, examiner's marks, ticks, comments and stamps (red/green pen), and Hindi printed text.
- Keep the structure: headings, numbered or bulleted points, tables, arrows ("→"). Wrap words the candidate UNDERLINED in __double underscores__.
- Every hand-drawn figure (diagram, flowchart, map, graph, table drawn as a sketch, mind-map) gets one entry in "figs" with a tight box. Its text labels go in "labels". Plain underlines, boxes drawn round a heading, and margin lines are NOT figures.
- For a flowchart, tree or cycle diagram also give "mermaid": the same figure as Mermaid "graph TD" code. For maps and sketches use null.

Reply with ONLY this JSON, no commentary:
{"kind": "answer" | "cover" | "instructions" | "question_paper" | "blank" | "other",
 "segments": [
   {"starts": true|false,
    "qno": "the question number written or printed beside it, or null",
    "blocks": [ {"k":"heading","text":"…"} | {"k":"para","text":"…"} | {"k":"bullets","items":["…"]} | {"k":"table","rows":[["…","…"]]} | {"k":"figure","fig":0} ],
    "role_first": "intro" | null, "role_last": "conclusion" | null }
 ],
 "figs": [ {"box":[ymin,xmin,ymax,xmax], "kind":"flowchart|diagram|map|graph|table|mindmap|other", "caption":"one line: what it shows", "labels":["…"], "mermaid": "… or null"} ]}
"starts": true when the segment begins the answer to one of the questions listed above (segments in page order, matched to that list in order); false when it continues the previous answer. A figure block's "fig" is that figure's index in "figs".`;
}
