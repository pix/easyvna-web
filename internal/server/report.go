package server

import (
	"bytes"
	"errors"
	"fmt"
	"html/template"
	"math"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/pix/easyvna-web/internal/i18n"
	"github.com/pix/easyvna-web/internal/rf"
)

// ---------- report model ----------

type reportKV struct{ K, V string }

type reportVerdict struct {
	Profile   string
	Band      string // "869 MHz band"
	Range     string // "863.00–870.00 MHz"
	Class     string // good / ok / bad / na
	Label     string // PASS / OK / FAIL / N/A / CHECK
	WorstSWR  string
	WorstAt   string
	Resonance string
	Offset    string
	RL        string
	ML        string
	Z, ZAt    string // impedance at the band reference
	BW2       string
	Q         string
	Note      string
}

type reportSection struct {
	Label   string
	Res     *Result
	SWR     template.HTML
	RL      template.HTML
	Z       template.HTML
	Smith   template.HTML
	Key     []reportKV
	KeyRows [][]reportKV // Key in pairs, for a compact two-column table
	CalNote string
	CalOK   bool
	Drift   *DriftReport // previous measurement of this antenna / drift
}

type reportHold struct {
	Label     string
	Positions int
	Spread    string
	Range     string
	WorstBand string
	Rows      []HoldPosView
}

type reportData struct {
	ReportID  string
	Name      string
	Notes     string
	Generated time.Time
	Device    string
	Firmware  string
	Simulated bool
	Profiles  string
	CalState  string
	CalOK     bool
	Verdicts  []reportVerdict
	Sections  []reportSection
	Trim      *TrimSession
	TrimSpark template.HTML
	Hold      *reportHold
	Compare   *CompareSession
	Warnings  []rf.Warning
	Batch     *BatchView    // BATCH: statistics of a lot (optional)
	BatchPlot template.HTML // its resonance strip
	Photo     string        // the antenna's photo (data: URL, checked)
	Link      string        // its product / source link (clean)
	LinkText  string
	QR        template.HTML
	// PhotoCaption / LinkNote: small print under the photo and the link.
	PhotoCaption string
	LinkNote     string
}

// verdictText is the translated PASS / OK / FAIL label of a verdict code
// ("" for the others).
func verdictText(v string) string {
	switch v {
	case "good":
		return i18n.T("PASS")
	case "ok":
		return i18n.T("OK")
	case "bad":
		return i18n.T("FAIL")
	}
	return ""
}

func mhzF(f float64) string { return fmt.Sprintf("%.2f", f/1e6) }

func swrF(v float64) string {
	if v >= 99 {
		return ">99"
	}
	return fmt.Sprintf("%.2f", v)
}

// signed1 formats v with one decimal and a sign, without "-0.0".
func signed1(v float64) string {
	r := math.Round(v*10) / 10
	if r == 0 {
		return "0.0"
	}
	return fmt.Sprintf("%+.1f", r)
}

var reportFuncs = template.FuncMap{
	"smallprint": smallPrintHTML,
	"mhz":        mhzF,
	"mhz3":       func(f float64) string { return fmt.Sprintf("%.3f", f/1e6) },
	"f1":         func(v float64) string { return fmt.Sprintf("%.1f", v) },
	"f2":         func(v float64) string { return fmt.Sprintf("%.2f", v) },
	"sgn1":       signed1,
	"swr":        swrF,
	"neg":        func(v float64) float64 { return -v },
	"time":       func(t time.Time) string { return t.Format("2006-01-02 15:04") },
	"hms":        func(t time.Time) string { return t.Format("15:04:05") },
	"inc":        func(i int) int { return i + 1 },
	"dmhz":       func(f, t float64) string { return signed1((f - t) / 1e6) },
	"refname":    refName,
	"mhzOf":      func(f float64) float64 { return f / 1e6 },
	"t":          i18n.T,
	"lang":       i18n.Lang,
	"methodname": func(m string) string {
		switch m {
		case "fit":
			return i18n.T("fit")
		case "ratio":
			return i18n.T("ratio")
		}
		return m
	},
	"z": func(r, x float64) string {
		sign := "+"
		if x < 0 {
			sign = "−"
		}
		return fmt.Sprintf("%.1f %s j%.1f Ω", r, sign, math.Abs(x))
	},
	"bw": func(b rf.Bandwidth) string {
		if !b.Found {
			return "–"
		}
		s := fmt.Sprintf("%.1f MHz", b.Width/1e6)
		if b.LoOpen || b.HiOpen {
			s = "≥ " + s
		}
		return s
	},
	"q": func(q float64) string {
		if q <= 0 {
			return "–"
		}
		return fmt.Sprintf("%.0f", q)
	},
}

var reportTmpl = template.Must(template.Must(template.New("report").Funcs(reportFuncs).Funcs(batchFuncs).Funcs(template.FuncMap{
	"photo": func(s string) template.URL { return template.URL(s) }, // checked by checkPhoto
}).Parse(batchStatsHTML)).Parse(reportHTML))

// refName names the REF of a comparison: its file, or when it was stored.
func refName(d *rf.RefDelta) string {
	if d == nil {
		return "REF"
	}
	if d.RefFile != "" {
		return "REF " + d.RefFile
	}
	if t, err := time.Parse(time.RFC3339, d.RefTime); err == nil {
		return "REF " + t.Format("2006-01-02 15:04")
	}
	return "REF"
}

func (s *Server) calNoteLocked(r *Result) (string, bool) {
	a := s.cal.Active
	switch {
	case r.Source != nil:
		return i18n.T("not known: opened from the file %s, not measured here", r.Source.File), false
	case !r.CalApplied:
		return i18n.T("not calibrated"), false
	case a == nil:
		return i18n.T("calibrated (range unknown)"), false
	case a.Start == r.Config.Start && a.Stop == r.Config.Stop:
		return i18n.T("calibrated for this range (%s)", a.Source), true
	case a.Start <= r.Config.Start && a.Stop >= r.Config.Stop:
		return i18n.T("calibration covers this range (%s, interpolated)", mhzRange(a.Start, a.Stop)), true
	}
	return i18n.T("calibration made for %s, not this range", mhzRange(a.Start, a.Stop)), false
}

func bandVerdict(prof string, b rf.BandSummary, warned bool) reportVerdict {
	v := reportVerdict{Profile: prof, Range: mhzRange(b.Band.Lo, b.Band.Hi), Class: verdictClass(b.Verdict)}
	v.Band = i18n.T("%s MHz band", b.Band.Name)
	if b.Band.Hi-b.Band.Lo < 1e6 {
		v.Band = i18n.T("%s MHz sub-band", b.Band.Name)
	}
	v.Label = verdictText(b.Verdict)
	if v.Label == "" {
		v.Label = i18n.T("N/A")
	}
	if warned {
		v.Label, v.Class, v.Note = i18n.T("CHECK"), "na", i18n.T("measurement warning: see above")
	}
	v.WorstSWR, v.WorstAt = swrF(b.WorstSWR), mhzF(b.WorstSWRFreq)+" MHz"
	v.RL, v.ML = fmt.Sprintf("%.1f dB", b.WorstRL), fmt.Sprintf("%.2f dB", b.WorstML)
	v.Z, v.ZAt = reportFuncs["z"].(func(float64, float64) string)(b.ZRefR, b.ZRefX), mhzF(b.Band.Reference())+" MHz"
	v.Resonance, v.Offset = "–", "–"
	if b.DipFreq != nil {
		v.Resonance = mhzF(*b.DipFreq) + " MHz"
		ref := b.Band.Reference()
		v.Offset = i18n.T("%s MHz vs %s", signed1(*b.DipOffset/1e6), fmt.Sprintf("%.3g", ref/1e6))
		if b.DipEdgeOff != nil && *b.DipEdgeOff == 0 {
			v.Offset += " " + i18n.T("(in band)")
		}
	}
	if !b.Covered && v.Note == "" {
		v.Note = i18n.T("sweep does not cover the whole band")
	}
	return v
}

func verdictClass(v string) string {
	switch v {
	case "good", "ok", "bad":
		return v
	}
	return "na"
}

// buildReport assembles the report for the chosen profiles.
func (s *Server) buildReport(id, name, notes string, profiles []string, trimName string, hist []HistoryEntry, batch *Batch, ant *AntennaInfo) ([]byte, []HistoryEntry, error) {
	var logged []HistoryEntry
	s.mu.Lock()
	d := reportData{ReportID: id, Name: name, Notes: notes, Generated: time.Now()}
	if ant != nil {
		d.Photo, d.Link, d.LinkText, d.QR = ant.Photo, ant.Link, LinkText(ant.Link), qrSVG(ant.Link, 22)
		d.PhotoCaption, d.LinkNote = ant.PhotoCaption, ant.LinkNote
	}
	if s.info != nil {
		d.Device = s.info.Model
		d.Firmware = s.info.Version
		if s.info.Fork != "" {
			d.Firmware += " · " + s.info.Fork
		}
		d.Simulated = s.info.Mock
		if s.info.Experimental {
			d.Device += " " + i18n.T("(experimental driver)")
		}
	}
	switch st := s.cal.Status; {
	case !st.Known:
		d.CalState = i18n.T("unknown")
	case st.Applied && s.cal.Active != nil:
		d.CalState, d.CalOK = i18n.T("applied · %s, %s", s.cal.Active.Source, mhzRange(s.cal.Active.Start, s.cal.Active.Stop)), true
	case st.Applied:
		d.CalState, d.CalOK = i18n.T("applied (range unknown)"), true
	default:
		d.CalState = i18n.T("not applied")
	}
	order, labels := map[string]int{}, map[string]string{}
	for i, p := range s.profiles {
		order[p.ID] = i
		if p.Identify {
			labels[p.ID] = i18n.T("%s sweep", p.Label) + " · " + p.Sub
		} else {
			labels[p.ID] = i18n.T("%s MHz profile", p.Label) + " · " + p.Sub
		}
	}
	var picked []*Result
	for _, pid := range profiles {
		if r := s.lastByProfile[pid]; r != nil {
			picked = append(picked, r)
		}
	}
	sort.SliceStable(picked, func(i, j int) bool { return order[picked[i].Config.Profile] < order[picked[j].Config.Profile] })
	var profNames []string
	for _, r := range picked {
		label := labels[r.Config.Profile]
		if r.Source != nil {
			label = fileLabel(r.Source) + " · " + mhzRange(r.Config.Start, r.Config.Stop)
		}
		if label == "" {
			label = i18n.T("Custom sweep") + " · " + mhzRange(r.Config.Start, r.Config.Stop)
		}
		profNames = append(profNames, strings.SplitN(label, " · ", 2)[0])
		warned := rf.Suspect(r.Summary.Warnings)
		sec := reportSection{Label: label, Res: r}
		sec.CalNote, sec.CalOK = s.calNoteLocked(r)
		if !r.Config.Identify {
			for i, b := range r.Summary.Bands {
				v := bandVerdict(r.Config.Profile, b, warned)
				if i == 0 {
					v.BW2, v.Q = "–", "–"
					if r.Summary.BW2.Found {
						v.BW2 = reportFuncs["bw"].(func(rf.Bandwidth) string)(r.Summary.BW2)
					}
					if r.Summary.Q > 0 {
						v.Q = fmt.Sprintf("%.0f", r.Summary.Q)
					}
				}
				d.Verdicts = append(d.Verdicts, v)
			}
		}
		for _, w := range r.Summary.Warnings {
			w.Title = strings.SplitN(label, " · ", 2)[0] + ": " + w.Title
			d.Warnings = append(d.Warnings, w)
		}
		e := s.historyEntryLocked(r, "report")
		logged = append(logged, e)
		sec.Drift = detectDrift(mergeHistory(append([]HistoryEntry(nil), hist...), e))
		sec.SWR, sec.RL = reportPlots(r)
		sec.Z = impedancePlot(r)
		sec.Smith = smithSVG(r, 52)
		sm := r.Summary
		sec.Key = []reportKV{
			{i18n.T("Best SWR"), i18n.T("%s @ %s MHz", swrF(sm.MinSWR), mhzF(sm.MinSWRFreq))},
			{i18n.T("Return loss there"), fmt.Sprintf("%.1f dB", sm.BestRL)},
			{i18n.T("Mismatch loss there"), fmt.Sprintf("%.2f dB", sm.MLAtMin)},
			{i18n.T("Impedance there"), reportFuncs["z"].(func(float64, float64) string)(sm.ZAtMinR, sm.ZAtMinX)},
			{i18n.T("SWR < 2 bandwidth"), reportFuncs["bw"].(func(rf.Bandwidth) string)(sm.BW2)},
			{i18n.T("Q (estimated)"), reportFuncs["q"].(func(float64) string)(sm.Q)},
			{i18n.T("Sweep"), i18n.T("%s, %d points", mhzRange(r.Config.Start, r.Config.Stop), len(r.Freq)) + avgNote(r.AvgN)},
			{i18n.T("Calibration"), sec.CalNote},
		}
		if r.Accept != nil {
			sec.Key = append(sec.Key, reportKV{i18n.T("Acceptance"), r.Accept.Window.Text})
		} else if !r.Config.Identify && len(r.Config.Bands) > 0 {
			sec.Key = append(sec.Key, reportKV{i18n.T("Acceptance"), i18n.T("band SWR < %.1f", r.Config.Accept.Limit())})
		}
		if r.Multi != nil {
			sec.Key = append(sec.Key, reportKV{i18n.T("Measurement"), r.Multi.Text})
		}
		if n := s.setupNoteFor(r); n != nil {
			sec.Key = append(sec.Key, reportKV{i18n.T("Setup check"), n.Time.Format("15:04") + ": " + n.Line})
		}
		for i := 0; i < len(sec.Key); i += 2 {
			sec.KeyRows = append(sec.KeyRows, sec.Key[i:min(i+2, len(sec.Key))])
		}
		d.Sections = append(d.Sections, sec)
	}
	d.Profiles = strings.Join(profNames, ", ")
	if s.compare != nil && len(s.compare.Leaderboard) > 1 {
		c := *s.compare
		d.Compare = &c
	}
	if hs := s.hold; hs.h != nil && len(hs.h.Positions) > 0 {
		sum := hs.h.Summary()
		h := &reportHold{Label: labels[hs.profile], Positions: sum.Positions,
			Spread: fmt.Sprintf("%.1f MHz", sum.ResSpread/1e6), Range: mhzF(sum.ResMin) + "–" + mhzF(sum.ResMax) + " MHz", WorstBand: "–"}
		if h.Label == "" {
			h.Label = hs.label
		}
		if sum.WorstBand > 0 {
			h.WorstBand = i18n.T("%s (position #%d)", swrF(sum.WorstBand), sum.WorstBandID)
		}
		for _, p := range hs.h.Positions {
			h.Rows = append(h.Rows, HoldPosView{ID: p.ID, Time: p.Time, ResFreq: p.ResFreq, MinSWR: p.MinSWR, BandWorst: p.BandWrst})
		}
		d.Hold = h
	}
	s.mu.Unlock()

	if trimName != "" {
		if t, err := s.store.LoadTrim(trimName); err == nil && len(t.Entries) > 0 {
			t.predict()
			d.Trim = t
			d.TrimSpark = sparkSVG(t.Entries, t.Target)
		}
	}
	if batch != nil && len(batch.Antennas) > 0 {
		s.mu.Lock()
		c := cloneBatch(batch)
		s.mu.Unlock()
		v := s.batchViewOf(c)
		d.Batch, d.BatchPlot = &v, spreadSVG(v, 182, 27)
	}
	if len(d.Sections) == 0 && d.Trim == nil && d.Compare == nil && d.Hold == nil && d.Batch == nil {
		return nil, nil, errors.New(i18n.T("nothing to report yet: sweep at least one profile"))
	}
	var buf bytes.Buffer
	if err := reportTmpl.Execute(&buf, d); err != nil {
		return nil, nil, err
	}
	return buf.Bytes(), logged, nil
}

func avgNote(n int) string {
	if n > 1 {
		return i18n.T(", average of %d", n)
	}
	return ""
}

// reportPlots renders the SWR (full width) and return-loss plots.
func reportPlots(r *Result) (template.HTML, template.HTML) {
	maxSWR := 5.0
	if r.Config.Identify {
		maxSWR = 10
	}
	var marks []svgMark
	for _, dp := range r.Summary.Dips {
		marks = append(marks, svgMark{F: dp.Freq, Label: fmt.Sprintf("%.1f", dp.Freq/1e6)})
	}
	thr := limitLines(r.Config.Accept)
	swr := svgPlot{Wmm: 182, Hmm: 60, Freq: r.Freq, Series: []svgSeries{{Y: r.Derived.SWR, Color: svgTrace}},
		YMin: 1, YMax: maxSWR, YTicks: niceTicks(1, maxSWR, 4), YFmt: func(v float64) string { return fmt.Sprintf("%g", v) },
		YUnit: i18n.T("SWR"), Bands: r.Config.Bands, HLines: thr, Marks: marks, Title: i18n.T("SWR"), Class: "swr"}.render()
	lo := -30.0
	for _, v := range r.Derived.S11dB {
		lo = math.Min(lo, v)
	}
	lo = math.Max(-50, math.Floor(lo/10)*10)
	rl := svgPlot{Wmm: 124, Hmm: 52, Freq: r.Freq, Series: []svgSeries{{Y: r.Derived.S11dB, Color: svgTrace}},
		YMin: lo, YMax: 0, YTicks: niceTicks(lo, 0, 4), YFmt: func(v float64) string { return fmt.Sprintf("%g", v) },
		YUnit: "dB", Bands: r.Config.Bands,
		HLines: []svgHLine{{Y: -rlOfSWR(r.Config.Accept.Limit()), Label: i18n.T("SWR %s", fmtG(r.Config.Accept.Limit())), Dash: "9 5"},
			{Y: -rlOfSWR(r.Config.Accept.GoodLimit()), Label: i18n.T("SWR %s", fmtG(r.Config.Accept.GoodLimit())), Dash: "2 4"}},
		Title: i18n.T("Return loss (S11)"), Class: "rl"}.render()
	return swr, rl
}

// impedancePlot renders R and X (Ω) against frequency: R solid, X dashed,
// so the two stay apart in greyscale. Values are clipped to ±600 Ω like
// the UI's plot.
func impedancePlot(r *Result) template.HTML { return impedancePlotWith(r, 124, 46, nil) }

// impedancePlotWith draws the impedance plot at a given size, with the
// R and X of an optional REF trace (thin, in the REF colour).
func impedancePlotWith(r *Result, wmm, hmm float64, ref *Result) template.HTML {
	lo, hi := 0.0, 100.0
	for _, a := range [][]float64{r.Derived.R, r.Derived.X} {
		for _, v := range a {
			lo, hi = math.Min(lo, v), math.Max(hi, v)
		}
	}
	lo, hi = math.Max(lo, -600), math.Min(hi, 600)
	ticks := niceTicks(lo, hi, 4)
	if len(ticks) > 0 {
		lo, hi = math.Min(lo, ticks[0]), math.Max(hi, ticks[len(ticks)-1])
	}
	clip := func(a []float64) []float64 {
		out := make([]float64, len(a))
		for i, v := range a {
			out[i] = math.Max(lo, math.Min(hi, v))
		}
		return out
	}
	var series []svgSeries
	if ref != nil {
		series = append(series, svgSeries{Y: clip(ref.Derived.R), Color: svgRef, Width: 1.4}, svgSeries{Y: clip(ref.Derived.X), Color: svgRef, Width: 1.4, Dash: "7 4"})
	}
	series = append(series, svgSeries{Y: clip(r.Derived.R), Color: svgTrace}, svgSeries{Y: clip(r.Derived.X), Color: svgInk, Dash: "7 4"})
	return svgPlot{Wmm: wmm, Hmm: hmm, Freq: r.Freq, Series: series,
		YMin: lo, YMax: hi, YTicks: ticks, YFmt: func(v float64) string { return fmt.Sprintf("%g", v) },
		YUnit: "Ω", Bands: r.Config.Bands, HLines: []svgHLine{{Y: 50, Label: "50 Ω", Dash: "2 4"}},
		Title: i18n.T("Impedance: R solid, X dashed (Ω)"), Class: "z"}.render()
}

// ReportChoice lists what a report can include (for the REPORT dialog).
type ReportChoice struct {
	Profile string    `json:"profile"`
	Label   string    `json:"label"`
	Time    time.Time `json:"time"`
	Verdict string    `json:"verdict,omitempty"`
	File    bool      `json:"file,omitempty"` // opened from a file, not live
}

func (s *Server) reportChoicesLocked() []ReportChoice {
	out := []ReportChoice{}
	for _, p := range s.profiles {
		if r := s.lastByProfile[p.ID]; r != nil {
			c := ReportChoice{Profile: p.ID, Label: p.Label, Time: r.Time}
			if len(r.Summary.Bands) > 0 && !r.Config.Identify {
				c.Verdict = r.Summary.Bands[0].Verdict
			}
			out = append(out, c)
		}
	}
	for _, id := range []string{"custom", "custom2"} {
		if r := s.lastByProfile[id]; r != nil {
			lbl := i18n.T("Custom %s", mhzRange(r.Config.Start, r.Config.Stop))
			if id == "custom2" {
				lbl = i18n.T("Custom 2 %s", mhzRange(r.Config.Start, r.Config.Stop))
			}
			out = append(out, ReportChoice{Profile: id, Label: lbl, Time: r.Time})
		}
	}
	if r := s.lastByProfile["file"]; r != nil && r.Source != nil {
		c := ReportChoice{Profile: "file", Label: i18n.T("File %s", r.Source.File), Time: r.Time, File: true}
		if len(r.Summary.Bands) > 0 && !r.Config.Identify {
			c.Verdict = r.Summary.Bands[0].Verdict
		}
		out = append(out, c)
	}
	return out
}

func (s *Server) hReport(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name     string   `json:"name"`
		Notes    string   `json:"notes"`
		Profiles []string `json:"profiles"`
		Trim     string   `json:"trim"`
		Batch    string   `json:"batch"`
		Photo    *string  `json:"photo"` // the antenna's photo and link, remembered in its record
		Link     *string  `json:"link"`
		// Small print under the photo and the link, remembered too.
		PhotoCaption *string `json:"photoCaption"`
		LinkNote     *string `json:"linkNote"`
	}
	if err := readJSONMax(r, &req, maxPhotoBytes+(64<<10)); err != nil {
		writeErr(w, 400, err)
		return
	}
	name := strings.TrimSpace(req.Name)
	file, err := ReportFileName(name, time.Now())
	if err != nil {
		writeErr(w, 400, errors.New(i18n.T("give the antenna a name (1-80 characters)")))
		return
	}
	if req.Profiles == nil {
		s.mu.Lock()
		for _, c := range s.reportChoicesLocked() {
			req.Profiles = append(req.Profiles, c.Profile)
		}
		s.mu.Unlock()
	}
	var hist []HistoryEntry
	var ant *AntennaInfo
	if a, err := s.store.LoadAntenna(name); err == nil {
		hist, ant = a.History, a
	}
	if req.Photo != nil || req.Link != nil || req.PhotoCaption != nil || req.LinkNote != nil {
		a := &AntennaInfo{Name: name}
		if ant != nil {
			c := *ant
			a = &c
		}
		if req.Photo != nil {
			a.Photo = *req.Photo
		}
		if req.Link != nil {
			a.Link = *req.Link
		}
		if req.PhotoCaption != nil {
			a.PhotoCaption = *req.PhotoCaption
		}
		if req.LinkNote != nil {
			a.LinkNote = *req.LinkNote
		}
		if err := a.clean(); err != nil {
			writeErr(w, 400, err)
			return
		}
		a.Updated = time.Now()
		if err := s.store.SaveAntenna(a); err != nil {
			writeErr(w, 500, err)
			return
		}
		ant = a
	}
	var batch *Batch
	if req.Batch != "" {
		if batch, err = s.loadBatchFor(req.Batch); err != nil {
			batchErr(w, err)
			return
		}
	}
	html, logged, err := s.buildReport(strings.TrimSuffix(file, ".html"), name, req.Notes, req.Profiles, req.Trim, hist, batch, ant)
	if err != nil {
		writeErr(w, 409, err)
		return
	}
	if len(logged) > 0 {
		if _, err := s.addHistory(name, logged...); err != nil {
			s.log.Printf("history %s: %v", name, err)
		}
	}
	if err := s.store.SaveReportFile(file, html); err != nil {
		writeErr(w, 500, err)
		return
	}
	s.publishState()
	writeJSON(w, 200, map[string]string{"file": file, "url": "api/reports/" + file})
}

func (s *Server) hReportList(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.store.ListReports())
}

func (s *Server) hReportGet(w http.ResponseWriter, r *http.Request) {
	b, err := s.store.ReadReportFile(r.PathValue("file"))
	if errors.Is(err, ErrBadReportName) {
		writeErr(w, 400, err)
		return
	}
	if err != nil {
		writeErr(w, 404, err)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	disp := "inline"
	if r.URL.Query().Get("download") != "" {
		disp = "attachment"
	}
	w.Header().Set("Content-Disposition", fmt.Sprintf(`%s; filename="%s"`, disp, r.PathValue("file")))
	_, _ = w.Write(b)
}
