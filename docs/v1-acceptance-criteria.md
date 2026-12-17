# Room Booking V1 Acceptance Criteria

V1 is for employees of a small office. It includes two preconfigured demo accounts and three preconfigured rooms. All three rooms use Monday through Friday, 08:00–18:00 Bolivia time. Room and schedule administration and account registration are outside the scope of V1.

## AC-01 — Sign in and sign out

- Both demo accounts can sign in with valid credentials and sign out. Invalid credentials do not start a session.
- An employee must be signed in to create a booking, view their own bookings, or cancel one. After signing out, those actions require signing in again.

## AC-02 — View room availability

- An employee can select any of the three rooms and a date. The schedule shows availability for that room and date based on opening hours and confirmed bookings.
- The agenda uses Bolivia time regardless of the browser's time zone. Saturdays and Sundays have no bookable times.

## AC-03 — Select a valid time and duration

- Bookings start in the future, on the hour or at half past, and last 30, 60, or 90 minutes. The full booking must fit within opening hours.
- On an otherwise free future weekday, a 30-minute booking starting at 17:30 is valid and a 60-minute booking starting at 17:30 is rejected.

## AC-04 — Confirm a booking

- A signed-in employee can confirm an available room, date, start time, and duration. The title is optional.
- On success, the employee sees a confirmation and the booking appears in their upcoming bookings. A supplied title appears there.

## AC-05 — Prevent overlapping bookings

- An overlapping booking for the same room is rejected. If both accounts request overlapping times in the same room concurrently, exactly one booking is confirmed. The other employee sees that the time is occupied and can choose a different time.
- Adjacent bookings in the same room are allowed. A booking that ends at 11:00 does not block a booking that starts at 11:00. Different rooms can be booked for the same time.

## AC-06 — Keep booking details private

- In My Bookings, each employee sees only their own upcoming bookings, with room, date, start and end times, and the title if supplied.
- Other employees see the time as occupied in the agenda. They cannot view the booking title or who booked it, or cancel another employee's booking.

## AC-07 — Cancel before the start time

- The employee who made a booking can cancel it at any time before it starts, with no minimum notice. A 10:00 booking can be canceled at 09:59, but cannot be canceled at 10:00 or afterward.
- Once canceled, the booking disappears from My Bookings, and the released time can be booked again if the usual scheduling rules still allow it.
