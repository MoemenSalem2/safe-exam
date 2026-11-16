import React from 'react';
import { NavLink } from 'react-router-dom';

export const Header: React.FC = () => {
  return (
    <header className="header">
      <NavLink to="/" className="logo">
        SafeExam Platform
      </NavLink>
      <nav className="nav-links">
        <NavLink to="/" end>
          Overview
        </NavLink>
        <NavLink to="/health">System Health</NavLink>
      </nav>
    </header>
  );
};
