"""HR URL routing (standalone) — Staff + stubs for dropped modules."""
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register(r'staff', views.StaffViewSet, basename='staff')
router.register(r'staff-bank-accounts', views.StaffBankAccountViewSet, basename='staff-bank-account')
router.register(r'staff-id-proofs', views.StaffIDProofViewSet, basename='staff-id-proof')
router.register(r'shifts', views.ShiftViewSet, basename='shift')
router.register(r'attendance', views.AttendanceViewSet, basename='attendance')
router.register(r'leave', views.LeaveViewSet, basename='leave')
router.register(r'overtime', views.OvertimeViewSet, basename='overtime')
router.register(r'payroll', views.PayrollViewSet, basename='payroll')
router.register(r'payroll-adjustments', views.PayrollAdjustmentViewSet, basename='payroll-adjustment')
router.register(r'holiday-calendars', views.HolidayCalendarViewSet, basename='holiday-calendar')
router.register(r'holiday-dates', views.HolidayDateViewSet, basename='holiday-date')
router.register(r'rotation-patterns', views.RotationPatternViewSet, basename='rotation-pattern')
router.register(r'rotation-assignments', views.RotationAssignmentViewSet, basename='rotation-assignment')

app_name = 'hr'
urlpatterns = router.urls
