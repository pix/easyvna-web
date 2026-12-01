package rf

import (
	"math"
	"sort"

	"github.com/pix/easyvna-web/internal/i18n"
)

// LoRa / ISM bands used for classification. Ref is the frequency that
// resonance offsets are measured from (it matches the custom firmware's
// "offset ref" column); bands without one use their centre.
var (
	Band433    = Band{Name: "433", Lo: 433.05e6, Hi: 434.79e6, Ref: 433.92e6}
	Band869    = Band{Name: "869", Lo: 863e6, Hi: 870e6, Ref: 869e6}
	Band869g3  = Band{Name: "869.4–869.65", Lo: 869.4e6, Hi: 869.65e6}
	Band915    = Band{Name: "915", Lo: 902e6, Hi: 928e6, Ref: 915e6}
	LoRaBands  = []Band{Band433, Band869, Band915}
	nearFactor = 0.15 // a dip within ±15 % of a band reference counts as "near" it
)

// Centre returns the arithmetic band centre.
func (b Band) Centre() float64 { return (b.Lo + b.Hi) / 2 }

// Reference returns the offset reference frequency (Ref, or the centre).
func (b Band) Reference() float64 {
	if b.Ref > 0 {
		return b.Ref
	}
	return b.Centre()
}

// Verdict grades a worst-case in-band SWR against the default limit (2):
// good < 1.5, ok < 2, else bad. See VerdictAt.
func Verdict(worstSWR float64) string { return VerdictAt(worstSWR, DefaultSWRLimit) }

// Dip is a local minimum of SWR (maximum of return loss), i.e. a resonance
// that the antenna is (more or less) matched at.
type Dip struct {
	Index      int       `json:"index"`
	Freq       float64   `json:"freq"` // Hz, parabolically interpolated
	SWR        float64   `json:"swr"`
	RL         float64   `json:"rl"`
	R          float64   `json:"r"`
	X          float64   `json:"x"`
	Prominence float64   `json:"prominence"` // dB of return loss
	BW2        Bandwidth `json:"bw2"`
	ML         float64   `json:"ml"`          // mismatch loss at the dip, dB
	Q          float64   `json:"q,omitempty"` // from the SWR<2 bandwidth
	// Classification against the LoRa bands.
	Band           string  `json:"band"` // nearest band name
	InBand         bool    `json:"inBand"`
	Near           bool    `json:"near"`
	OffsetEdge     float64 `json:"offsetEdge"` // Hz to nearest band edge; <0 below, >0 above, 0 inside
	OffsetRef      float64 `json:"offsetRef"`  // Hz relative to the band reference
	HarmonicOf     float64 `json:"harmonicOf,omitempty"`
	HarmonicN      int     `json:"harmonicN,omitempty"`
	LengthScalePct float64 `json:"lengthScalePct,omitempty"` // suggested length change, %
	Advice         string  `json:"advice"`
}

// FindDips returns resonance dips: local return-loss maxima with at least
// minProm dB of prominence and at least minRL dB of return loss. Dips at the
// very edge of the sweep are ignored because their true minimum may lie
// outside it. Steps of the trace (see FindSteps) are removed before the
// search so that a jump is not taken for a resonance; the reported values
// are the measured ones.
func FindDips(freq []float64, d Derived, minProm, minRL float64) []Dip {
	n := len(freq)
	rl := d.RL
	steps := FindSteps(freq, d)
	if r := destepRL(d, steps); r != nil {
		rl = r
	}
	nearStep := func(i int) bool { // what the trace does across a step is unknown
		for _, s := range steps {
			if i >= s.Index-3 && i <= s.Index+2 {
				return true
			}
		}
		return false
	}
	dips := []Dip{} // never nil: encodes as [] for the UI
	for i := 1; i < n-1; i++ {
		if !(rl[i] > rl[i-1] && rl[i] >= rl[i+1]) || rl[i] < minRL || nearStep(i) {
			continue
		}
		// Prominence: walk outwards until higher terrain, tracking the minimum.
		minL, minR := rl[i], rl[i]
		for k := i - 1; k >= 0; k-- {
			if rl[k] > rl[i] {
				break
			}
			minL = math.Min(minL, rl[k])
		}
		for k := i + 1; k < n; k++ {
			if rl[k] > rl[i] {
				break
			}
			minR = math.Min(minR, rl[k])
		}
		prom := rl[i] - math.Max(minL, minR)
		if prom < minProm {
			continue
		}
		dip := Dip{Index: i, Freq: freq[i], SWR: d.SWR[i], RL: d.RL[i], R: d.R[i], X: d.X[i], Prominence: prom}
		// Parabolic refinement of the peak position.
		den := rl[i-1] - 2*rl[i] + rl[i+1]
		if den < 0 {
			off := 0.5 * (rl[i-1] - rl[i+1]) / den
			if off > -1 && off < 1 {
				step := (freq[i+1] - freq[i-1]) / 2
				dip.Freq = freq[i] + off*step
			}
		}
		dip.BW2 = SWRBandwidth(freq, d.SWR, i, 2)
		dip.ML = MismatchLoss(GammaFromSWR(dip.SWR))
		if dip.BW2.Found && !dip.BW2.LoOpen && !dip.BW2.HiOpen {
			dip.Q = QFromBandwidth(dip.Freq, dip.BW2.Width, 2)
		}
		dips = append(dips, dip)
	}
	sort.Slice(dips, func(a, b int) bool { return dips[a].Freq < dips[b].Freq })
	return dips
}

// ClassifyDips fills in band, harmonic and advice fields.
func ClassifyDips(dips []Dip, bands []Band) {
	for i := range dips {
		dp := &dips[i]
		// Harmonic / higher-order mode of a lower, deeper-or-similar dip?
		for j := 0; j < i; j++ {
			r := dp.Freq / dips[j].Freq
			nr := math.Round(r)
			if nr >= 2 && nr <= 5 && math.Abs(r-nr)/nr < 0.08 {
				dp.HarmonicOf, dp.HarmonicN = dips[j].Freq, int(nr)
				break
			}
		}
		best := -1
		bestDist := math.Inf(1)
		for k, b := range bands {
			dist := 0.0
			switch {
			case dp.Freq < b.Lo:
				dist = b.Lo - dp.Freq
			case dp.Freq > b.Hi:
				dist = dp.Freq - b.Hi
			}
			if dist/b.Reference() < bestDist {
				bestDist, best = dist/b.Reference(), k
			}
		}
		if best < 0 {
			dp.Advice = i18n.T("No reference bands.")
			continue
		}
		b := bands[best]
		dp.Band = b.Name
		dp.OffsetRef = dp.Freq - b.Reference()
		switch {
		case dp.Freq < b.Lo:
			dp.OffsetEdge = dp.Freq - b.Lo
		case dp.Freq > b.Hi:
			dp.OffsetEdge = dp.Freq - b.Hi
		}
		dp.InBand = dp.OffsetEdge == 0
		dp.Near = dp.InBand || math.Abs(dp.OffsetRef) <= nearFactor*b.Reference()
		dp.Advice = dipAdvice(dp, b)
	}
}

func dipAdvice(dp *Dip, b Band) string {
	harm := ""
	if dp.HarmonicN > 0 {
		harm = " " + i18n.T("≈%d× the %.1f MHz dip: probably a higher-order mode, tune the fundamental instead.",
			dp.HarmonicN, dp.HarmonicOf/1e6)
	}
	switch {
	case dp.InBand:
		return i18n.T("In the %s band (%+.1f MHz from %.2f MHz).", b.Name, dp.OffsetRef/1e6, b.Reference()/1e6) + harm
	case !dp.Near:
		return i18n.T("Not near a LoRa band.") + harm
	case dp.HarmonicN > 0:
		if dp.OffsetEdge < 0 {
			return i18n.T("%.1f MHz below the %s band.", math.Abs(dp.OffsetEdge)/1e6, b.Name) + harm
		}
		return i18n.T("%.1f MHz above the %s band.", math.Abs(dp.OffsetEdge)/1e6, b.Name) + harm
	}
	// Resonant length scales ~1/f: new length = old · f_res / f_centre.
	dp.LengthScalePct = 100 * (dp.Freq/b.Reference() - 1)
	if dp.OffsetEdge > 0 {
		return i18n.T("%.1f MHz above the %s band (%.1f–%.1f MHz). If this is a monopole/dipole/whip it is too short: lengthen it by about %.1f %%.",
			math.Abs(dp.OffsetEdge)/1e6, b.Name, b.Lo/1e6, b.Hi/1e6, math.Abs(dp.LengthScalePct))
	}
	return i18n.T("%.1f MHz below the %s band (%.1f–%.1f MHz). If this is a monopole/dipole/whip it is too long: shorten it by about %.1f %%.",
		math.Abs(dp.OffsetEdge)/1e6, b.Name, b.Lo/1e6, b.Hi/1e6, math.Abs(dp.LengthScalePct))
}

// NearestDip returns the resonance dip of band b: the dip closest to the
// band reference among the main dips near it (within ±15 %, prominence at
// least half the largest there), so that a ripple next to the band does not
// hide the real resonance a little further. Without a dip near the band it
// is the closest dip, or nil.
func NearestDip(dips []Dip, b Band) *Dip {
	ref := b.Reference()
	maxProm := -1.0
	for _, dp := range dips {
		if math.Abs(dp.Freq-ref) <= nearFactor*ref && dp.Prominence > maxProm {
			maxProm = dp.Prominence
		}
	}
	var best *Dip
	for i := range dips {
		dp := &dips[i]
		if maxProm >= 0 && (math.Abs(dp.Freq-ref) > nearFactor*ref || dp.Prominence < mainDipShare*maxProm) {
			continue
		}
		if best == nil || math.Abs(dp.Freq-ref) < math.Abs(best.Freq-ref) {
			best = dp
		}
	}
	return best
}

// mainDipShare: a dip near a band counts as one of its main dips when its
// prominence is at least this share of the largest one there.
const mainDipShare = 0.5
