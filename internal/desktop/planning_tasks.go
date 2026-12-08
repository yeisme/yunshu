package desktop

import (
	"context"

	"yunshu/internal/app"
)

func (s *Service) ListTasks(q app.ListPlanningTasksQuery) ([]app.PlanningTask, error) {
	if s.rt.Dataset() == DatasetDemo {
		return []app.PlanningTask{}, nil
	}
	a, err := s.ReadApp()
	if err != nil {
		return []app.PlanningTask{}, err
	}
	return a.ListTasks(context.Background(), q)
}

func (s *Service) CreateTask(req app.PlanningTaskCreateRequest) (app.PlanningTask, error) {
	return Command(s, (*app.App).CreateTask, req)
}

func (s *Service) UpdateTask(taskID string, req app.PlanningTaskUpdateRequest) (app.PlanningTask, error) {
	return CommandOn(s, (*app.App).UpdateTask, taskID, req)
}

func (s *Service) ArchiveTask(taskID string) error {
	a, err := s.WriteApp()
	if err != nil {
		return err
	}
	return a.ArchiveTask(context.Background(), taskID)
}

func (s *Service) ClearCompletedTasks(subjectKind, subjectID string) (int, error) {
	a, err := s.WriteApp()
	if err != nil {
		return 0, err
	}
	return a.ClearCompletedTasks(context.Background(), subjectKind, subjectID)
}

func (s *Service) AddSubtask(taskID string, req app.PlanningSubtaskCreateRequest) (app.PlanningSubtask, error) {
	return CommandOn(s, (*app.App).AddSubtask, taskID, req)
}

func (s *Service) ToggleSubtask(taskID, subtaskID string) (app.PlanningSubtask, error) {
	a, err := s.WriteApp()
	if err != nil {
		return app.PlanningSubtask{}, err
	}
	return a.ToggleSubtask(context.Background(), taskID, subtaskID)
}

func (s *Service) ArchiveSubtask(taskID, subtaskID string) error {
	a, err := s.WriteApp()
	if err != nil {
		return err
	}
	return a.ArchiveSubtask(context.Background(), taskID, subtaskID)
}
