-- Full per-activity metrics from Garmin (pace, HR zones, cadence, power, running
-- dynamics, training effect, best splits…) for the 90-day training analysis.
ALTER TABLE garmin_activity ADD COLUMN detail_json TEXT;
