# Payroll overlapping-period decision pending

The candidate now rejects a new payroll when its inclusive calendar-date range
overlaps any existing payroll for the same interpreter. Adjacent periods whose
next start date is the day after the earlier end date remain eligible. The
guard applies to the manual Server Action service and the scheduled API writer.

This is a fail-closed safeguard for new writes. It does not edit, merge, delete,
or otherwise normalize historical payroll records. Existing overlapping rows
remain subject to individual administrative and accounting review.

Business approval is still required to define the authoritative payroll-window
policy, including whether legitimate corrections or supplemental payrolls may
overlap an earlier period and how they must be represented. Until approval,
overlapping generation is blocked and must not be resolved by changing prior
financial records.

Synthetic verification ran on disposable PostgreSQL 17.12. It covered partial
overlap, containment, identical windows, adjacent and disjoint windows,
concurrent overlapping requests, a shared API/Server Action production date,
already-linked or settled production, and an overlapping paid record. No
production database or accounting data was changed.
