package server

import (
	"errors"
	"github.com/pix/easyvna-web/internal/i18n"
	"math"
)

// A calibration is only valid over the range and points it was measured on,
// so the slot it is saved to must agree: a profile's slot holds that
// profile's own calibration (the EasyVNA firmware and the auto-recall check
// the range and points before using it), anything else goes to CUSTOM.

// sameRange reports whether a calibration range is exactly a profile's sweep.
func sameRange(r CalRange, p Profile) bool {
	return math.Abs(r.Start-p.Start) < 1 && math.Abs(r.Stop-p.Stop) < 1 && (r.Points == 0 || r.Points == p.Points)
}

// calSlotForLocked is the slot a calibration over r belongs to: the profile
// with exactly that sweep, else CUSTOM (CUSTOM2 while on it).
func (s *Server) calSlotForLocked(r CalRange) int {
	for _, p := range s.profiles {
		if sameRange(r, p) {
			return p.CalSlot
		}
	}
	if s.cfg.Profile == "custom2" {
		return Custom2Slot
	}
	return CustomSlot
}

// checkSaveSlotLocked refuses to save a calibration over r to the slot of a
// profile with another sweep: it would replace that profile's calibration
// with one its firmware profile or the auto-recall then ignores.
func (s *Server) checkSaveSlotLocked(slot int, r CalRange) error {
	for _, p := range s.profiles {
		if p.CalSlot != slot || sameRange(r, p) {
			continue
		}
		where := i18n.T("save it as %s instead", s.slotNameLocked(s.calSlotForLocked(r)))
		if s.calSlotForLocked(r) == slot {
			where = i18n.T("save it to a slot no profile uses")
		}
		return errors.New(i18n.T("this would replace the %s calibration (%s, %d points) with one over %s, %d points: %s",
			p.Label, mhzRange(p.Start, p.Stop), p.Points, mhzRange(r.Start, r.Stop), r.Points, where))
	}
	return nil
}

// endTuneForCalLocked closes TUNE before a calibration step: TUNE sweeps a
// narrow 101 point window, and the calibration is for the profile under it.
func (s *Server) endTuneForCalLocked() bool {
	t := s.tune
	if t == nil {
		return false
	}
	s.tune = nil
	avg := s.cfg.Avg
	s.cfg = t.Base
	s.cfg.Avg = avg
	return true
}

// slotNameLocked names a calibration slot for the user: the profile that
// owns it ("869", "Find"), "CUSTOM", "CUSTOM2", or "slot N" for a free one.
func (s *Server) slotNameLocked(n int) string {
	for _, p := range s.profiles {
		if p.CalSlot == n {
			return p.Label
		}
	}
	if n == CustomSlot {
		return "CUSTOM"
	}
	if n == Custom2Slot {
		return "CUSTOM2"
	}
	return i18n.T("slot %d", n)
}

func (s *Server) slotName(n int) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.slotNameLocked(n)
}
