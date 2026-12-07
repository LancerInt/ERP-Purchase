"""HR views (standalone) — Staff CRUD + child records.

Stub ViewSets for shifts / attendance / leave / overtime / payroll /
holiday-calendars / holiday-dates / rotation-patterns / rotation-assignments
are included below so the frontend pages that reference these endpoints
get an empty list instead of a 404 or a server crash.
"""
from rest_framework import viewsets, filters, serializers as drf_serializers, status
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from django_filters.rest_framework import DjangoFilterBackend

from .models import Staff, StaffBankAccount, StaffIDProof
from .serializers import (
    StaffSerializer, StaffBankAccountSerializer, StaffIDProofSerializer,
)


class _StubViewSet(viewsets.ViewSet):
    """Returns empty results for endpoints whose models were dropped."""
    permission_classes = [IsAuthenticated]

    def list(self, request):
        return Response([])

    def retrieve(self, request, pk=None):
        return Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)

    def create(self, request):
        return Response({'detail': 'This module is not available yet.'}, status=status.HTTP_501_NOT_IMPLEMENTED)

    def update(self, request, pk=None):
        return Response({'detail': 'This module is not available yet.'}, status=status.HTTP_501_NOT_IMPLEMENTED)

    def partial_update(self, request, pk=None):
        return Response({'detail': 'This module is not available yet.'}, status=status.HTTP_501_NOT_IMPLEMENTED)

    def destroy(self, request, pk=None):
        return Response({'detail': 'This module is not available yet.'}, status=status.HTTP_501_NOT_IMPLEMENTED)


class ShiftViewSet(_StubViewSet):
    """Stub — shift model was dropped."""
    pass


class AttendanceViewSet(_StubViewSet):
    """Stub — attendance model was dropped."""

    @action(detail=False, methods=['get'], url_path='my_status')
    def my_status(self, request):
        return Response({'checked_in': False, 'last_record': None})

    @action(detail=False, methods=['post'], url_path='check_in')
    def check_in(self, request):
        return Response({'detail': 'Attendance module is not available yet.'}, status=status.HTTP_501_NOT_IMPLEMENTED)

    @action(detail=False, methods=['post'], url_path='check_out')
    def check_out(self, request):
        return Response({'detail': 'Attendance module is not available yet.'}, status=status.HTTP_501_NOT_IMPLEMENTED)

    @action(detail=False, methods=['get'], url_path='register')
    def register(self, request):
        return Response([])

    @action(detail=False, methods=['get', 'post'], url_path='face/status')
    def face_status(self, request):
        return Response({'enrolled': False})

    @action(detail=False, methods=['post'], url_path='face/enroll')
    def face_enroll(self, request):
        return Response({'detail': 'Not available.'}, status=status.HTTP_501_NOT_IMPLEMENTED)

    @action(detail=False, methods=['post'], url_path='face/reset')
    def face_reset(self, request):
        return Response({'detail': 'Not available.'}, status=status.HTTP_501_NOT_IMPLEMENTED)

    @action(detail=False, methods=['post'], url_path='face/admin-reset')
    def face_admin_reset(self, request):
        return Response({'detail': 'Not available.'}, status=status.HTTP_501_NOT_IMPLEMENTED)


class LeaveViewSet(_StubViewSet):
    """Stub — leave model was dropped."""

    @action(detail=False, methods=['get'], url_path='balance')
    def balance(self, request):
        return Response({})

    @action(detail=True, methods=['post'])
    def approve(self, request, pk=None):
        return Response({'detail': 'Not available.'}, status=status.HTTP_501_NOT_IMPLEMENTED)

    @action(detail=True, methods=['post'])
    def reject(self, request, pk=None):
        return Response({'detail': 'Not available.'}, status=status.HTTP_501_NOT_IMPLEMENTED)


class OvertimeViewSet(_StubViewSet):
    """Stub — overtime model was dropped."""

    @action(detail=True, methods=['post'])
    def approve(self, request, pk=None):
        return Response({'detail': 'Not available.'}, status=status.HTTP_501_NOT_IMPLEMENTED)

    @action(detail=True, methods=['post'])
    def reject(self, request, pk=None):
        return Response({'detail': 'Not available.'}, status=status.HTTP_501_NOT_IMPLEMENTED)


class PayrollViewSet(_StubViewSet):
    """Stub — payroll model was dropped."""

    @action(detail=False, methods=['post'], url_path='generate')
    def generate(self, request):
        return Response({'detail': 'Not available.'}, status=status.HTTP_501_NOT_IMPLEMENTED)

    @action(detail=True, methods=['post'])
    def regenerate(self, request, pk=None):
        return Response({'detail': 'Not available.'}, status=status.HTTP_501_NOT_IMPLEMENTED)


class PayrollAdjustmentViewSet(_StubViewSet):
    """Stub — payroll adjustment model was dropped."""
    pass


class HolidayCalendarViewSet(_StubViewSet):
    """Stub — holiday calendar model was dropped."""

    @action(detail=True, methods=['post'], url_path='seed-sundays')
    def seed_sundays(self, request, pk=None):
        return Response({'detail': 'Not available.'}, status=status.HTTP_501_NOT_IMPLEMENTED)

    @action(detail=True, methods=['post'], url_path='seed-national-holidays')
    def seed_national_holidays(self, request, pk=None):
        return Response({'detail': 'Not available.'}, status=status.HTTP_501_NOT_IMPLEMENTED)


class HolidayDateViewSet(_StubViewSet):
    """Stub — holiday date model was dropped."""
    pass


class RotationPatternViewSet(_StubViewSet):
    """Stub — rotation pattern model was dropped."""

    @action(detail=True, methods=['post'], url_path='set-steps')
    def set_steps(self, request, pk=None):
        return Response({'detail': 'Not available.'}, status=status.HTTP_501_NOT_IMPLEMENTED)


class RotationAssignmentViewSet(_StubViewSet):
    """Stub — rotation assignment model was dropped."""

    @action(detail=False, methods=['get'], url_path='resolve')
    def resolve(self, request):
        return Response([])


class StaffViewSet(viewsets.ModelViewSet):
    queryset = Staff.objects.all().select_related(
        'company', 'primary_location', 'default_godown', 'contractor_vendor',
    ).prefetch_related('id_proofs', 'bank_account')
    serializer_class = StaffSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_fields = ['company', 'primary_location', 'employment_status', 'staff_type', 'is_active']
    search_fields = ['staff_id', 'first_name', 'last_name', 'designation', 'department', 'contact_number', 'email']
    ordering_fields = ['staff_id', 'first_name', 'last_name', 'employment_start_date']


class StaffBankAccountViewSet(viewsets.ModelViewSet):
    queryset = StaffBankAccount.objects.select_related('staff').all()
    serializer_class = StaffBankAccountSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ['staff']


class StaffIDProofViewSet(viewsets.ModelViewSet):
    queryset = StaffIDProof.objects.select_related('staff').all()
    serializer_class = StaffIDProofSerializer
    permission_classes = [IsAuthenticated]
    filter_backends = [DjangoFilterBackend]
    filterset_fields = ['staff', 'document_type']
